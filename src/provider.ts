import { createHash } from 'node:crypto';
import { getServiceKey } from './auth-context';

type JsonObject = Record<string, unknown>;
type QueryValue = string | number | boolean | undefined;

export const ONBID_ENDPOINTS = {
  propertyList: {
    url: 'https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2',
    sourceUrl: 'https://www.data.go.kr/data/15157207/openapi.do',
  },
  propertyDetail: {
    url: 'https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2',
    sourceUrl: 'https://www.data.go.kr/data/15157247/openapi.do',
  },
  bidResultList: {
    url: 'https://apis.data.go.kr/B010003/OnbidCltrBidRsltListSrvc2/getCltrBidRsltList2',
    sourceUrl: 'https://www.data.go.kr/data/15157252/openapi.do',
  },
} as const;

export type OnbidEndpointName = keyof typeof ONBID_ENDPOINTS;

export class OnbidApiError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'OnbidApiError';
    this.code = code;
    this.status = status;
  }
}

type CacheEntry = { expiresAt: number; value: OnbidResponse };

const responseCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<OnbidResponse>>();
const upstreamQueues = new Map<string, Promise<void>>();
const lastUpstreamStart = new Map<string, number>();

const CACHE_MAX_ENTRIES = 500;
const MIN_UPSTREAM_INTERVAL_MS = 150;

export type OnbidResponse = {
  header: JsonObject;
  body: JsonObject;
  items: JsonObject[];
  totalCount?: number;
  pageNo?: number;
  numOfRows?: number;
};

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const normalized = value.replace(/[,%원\s]/g, '');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function compactObject(input: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== ''),
  );
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  const object = asObject(value);
  if (!object) return value;
  return Object.fromEntries(
    Object.entries(object)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)]),
  );
}

function keyFingerprint(serviceKey: string): string {
  return createHash('sha256').update(serviceKey).digest('hex').slice(0, 24);
}

export function buildOnbidUrl(
  endpointName: OnbidEndpointName,
  serviceKey: string,
  params: Record<string, QueryValue>,
): URL {
  const url = new URL(ONBID_ENDPOINTS[endpointName].url);
  url.searchParams.set('serviceKey', serviceKey);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

function extractGatewayError(data: JsonObject): { code: string; message: string } | undefined {
  const serviceResponse = asObject(data.OpenAPI_ServiceResponse);
  const commonHeader = asObject(serviceResponse?.cmmMsgHeader);
  if (commonHeader) {
    return {
      code: String(commonHeader.returnReasonCode ?? commonHeader.errMsg ?? 'UPSTREAM_ERROR'),
      message: String(commonHeader.returnAuthMsg ?? commonHeader.errMsg ?? '공공데이터 API 오류'),
    };
  }

  const envelope = asObject(data.response) ?? data;
  const header = asObject(envelope.header);
  const resultCode = String(header?.resultCode ?? '');
  if (resultCode && resultCode !== '00' && resultCode !== '0') {
    return {
      code: resultCode,
      message: String(header?.resultMsg ?? '공공데이터 API 오류'),
    };
  }
  return undefined;
}

function collectionItems(value: unknown): JsonObject[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is JsonObject => Boolean(asObject(item)));
  }
  const object = asObject(value);
  if (!object) return [];
  const nested = object.item;
  if (Array.isArray(nested)) {
    return nested.filter((item): item is JsonObject => Boolean(asObject(item)));
  }
  const one = asObject(nested);
  if (one) return [one];
  return [object];
}

export function parseOnbidResponse(data: unknown, status = 200): OnbidResponse {
  const root = asObject(data);
  if (!root) throw new OnbidApiError('INVALID_RESPONSE', '온비드 API가 JSON 객체를 반환하지 않았습니다.', status);

  const gatewayError = extractGatewayError(root);
  if (gatewayError) throw new OnbidApiError(gatewayError.code, gatewayError.message, status);

  const envelope = asObject(root.response) ?? root;
  const header = asObject(envelope.header) ?? {};
  const body = asObject(envelope.body) ?? {};
  const itemsContainer = asObject(body.items);
  const items = collectionItems(itemsContainer?.item ?? body.items);

  return {
    header,
    body,
    items,
    totalCount: asNumber(body.totalCount),
    pageNo: asNumber(body.pageNo),
    numOfRows: asNumber(body.numOfRows),
  };
}

function pruneCache(now: number): void {
  for (const [key, entry] of responseCache) {
    if (entry.expiresAt <= now) responseCache.delete(key);
  }
  while (responseCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value as string | undefined;
    if (!oldest) break;
    responseCache.delete(oldest);
  }
}

async function scheduleUpstream<T>(scope: string, operation: () => Promise<T>): Promise<T> {
  const previous = upstreamQueues.get(scope) ?? Promise.resolve();
  const result = previous.then(async () => {
    const waitMs = Math.max(
      0,
      (lastUpstreamStart.get(scope) ?? 0) + MIN_UPSTREAM_INTERVAL_MS - Date.now(),
    );
    if (waitMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    lastUpstreamStart.set(scope, Date.now());
    return operation();
  });
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  upstreamQueues.set(scope, settled);
  try {
    return await result;
  } finally {
    if (upstreamQueues.get(scope) === settled) upstreamQueues.delete(scope);
  }
}

async function fetchJson(url: URL): Promise<{ data: unknown; status: number }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'onbid-mcp/0.1.0',
        },
        signal: AbortSignal.timeout(15_000),
        cache: 'no-store',
      });
      const text = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new OnbidApiError(
          'INVALID_RESPONSE',
          `온비드 API가 JSON이 아닌 응답을 반환했습니다. HTTP ${response.status}`,
          response.status,
        );
      }

      if (!response.ok) {
        try {
          parseOnbidResponse(data, response.status);
        } catch (error) {
          if (error instanceof OnbidApiError) throw error;
        }
        throw new OnbidApiError('HTTP_ERROR', `온비드 API HTTP ${response.status}`, response.status);
      }
      return { data, status: response.status };
    } catch (error) {
      lastError = error;
      const retryable =
        !(error instanceof OnbidApiError) ||
        [500, 502, 503, 504].includes(error.status ?? 0);
      if (!retryable || attempt === 1) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  }

  if (lastError instanceof OnbidApiError) throw lastError;
  throw new OnbidApiError(
    'NETWORK_ERROR',
    lastError instanceof Error ? lastError.message : '온비드 API 연결에 실패했습니다.',
  );
}

async function requestOnbid(
  endpointName: OnbidEndpointName,
  params: Record<string, QueryValue>,
  ttlMs: number,
): Promise<OnbidResponse> {
  const serviceKey = getServiceKey();
  const fingerprint = keyFingerprint(serviceKey);
  const cacheKey = `${fingerprint}:${endpointName}:${JSON.stringify(stableValue(params))}`;
  const now = Date.now();
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.value;

  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const request = scheduleUpstream(fingerprint, async () => {
    const url = buildOnbidUrl(endpointName, serviceKey, params);
    const { data, status } = await fetchJson(url);
    return parseOnbidResponse(data, status);
  });
  inFlight.set(cacheKey, request);
  try {
    const value = await request;
    if (ttlMs > 0) {
      pruneCache(Date.now());
      responseCache.set(cacheKey, { expiresAt: Date.now() + ttlMs, value });
    }
    return value;
  } finally {
    inFlight.delete(cacheKey);
  }
}

function formatDateTime(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const digits = String(value).replace(/\D/g, '');
  if (digits.length < 8) return String(value) || undefined;
  const date = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  if (digits.length < 12) return date;
  return `${date}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:00+09:00`;
}

function normalizeNested(value: unknown): unknown {
  const object = asObject(value);
  if (object && 'item' in object) return collectionItems(object.item);
  return value;
}

export function normalizeProperty(item: JsonObject, includeRaw = false): JsonObject {
  const normalized = compactObject({
    propertyManagementNumber: item.cltrMngNo,
    publicAuctionConditionNumber: item.pbctCdtnNo,
    onbidPropertyNumber: item.onbidCltrno,
    onbidNoticeNumber: item.onbidPbancNo,
    publicAuctionNumber: item.pbctNo,
    round: item.pbctNsq,
    sequence: item.pbctsn,
    propertyName: item.onbidCltrNm,
    propertyTypeCode: item.prptDivCd,
    propertyTypeName: item.prptDivNm,
    disposalMethodCode: item.dspsMthodCd,
    disposalMethodName: item.dspsMthodNm,
    bidMethodCode: item.bidMthodCd,
    bidMethodName: item.bidMthodNm,
    competitionMethodCode: item.cptnMthodCd,
    competitionMethodName: item.cptnMthodNm,
    bidChannelCode: item.bidDivCd,
    bidChannelName: item.bidDivNm,
    statusCode: item.pbctStatCd,
    statusName: item.pbctStatNm,
    useCategory: compactObject({
      largeCode: item.cltrUsgLclsCtgrId,
      middleCode: item.cltrUsgMclsCtgrId,
      smallCode: item.cltrUsgSclsCtgrId,
      largeName: item.cltrUsgLclsCtgrNm,
      middleName: item.cltrUsgMclsCtgrNm,
      smallName: item.cltrUsgSclsCtgrNm,
    }),
    address: compactObject({
      fullLot: item.zadrNm,
      fullRoad: item.cltrRadr,
      province: item.lctnSdnm,
      cityDistrict: item.lctnSggnm,
      town: item.lctnEmdNm,
      lotPnu: item.ltnoPnu,
      roadPnu: item.rdnmPnu,
    }),
    bidStartsAt: formatDateTime(item.cltrBidBgngDt),
    bidEndsAt: formatDateTime(item.cltrBidEndDt),
    appraisedValueWon: asNumber(item.apslEvlAmt),
    minimumBidPriceText: item.lowstBidPrcIndctCont,
    firstBidPriceWon: asNumber(item.frstBidPrc),
    appraisalToMinimumBidRatio: asNumber(item.apslPrcCtrsLowstBidRto),
    firstToMinimumBidRatio: asNumber(item.frstCtrsLowstBidPrcRto),
    discountRatePercent: asNumber(item.feeRate),
    landAreaM2: asNumber(item.landSqms),
    buildingAreaM2: asNumber(item.bldSqms),
    partialShare: item.alcYn,
    failedBidCount: asNumber(item.usbdNft),
    bidProgressCount: asNumber(item.bidPrgnNft),
    privateContractAvailable: item.pvctTrgtYn,
    batchBid: item.batcBidYn,
    corrected: item.crtnYn,
    lastModifiedAt: formatDateTime(item.mdfcnDt),
    organizationName: item.orgNm,
    requestOrganizationName: item.rqstOrgNm,
    executionOrganizationName: item.exctOrgNm,
    deliveryResponsibility: item.evcRsbyTrgtCont,
    distributionClaimDeadline: item.dtbtRqrEdtmCont,
    locationAndSurroundings: item.locVntyPscdCont,
    incidentalConditions: item.icdlCdtnCont,
    currentUse: item.utlzPscdCont,
    otherInformation: item.cltrEtcCont,
    survivingRights: item.dsplVldCont,
    buyerQualifications: item.purrQlfcCont,
    cautions: item.pytnMtrsCont,
    imageUrls: normalizeNested(item.potoUrlList),
    cadastralMapUrls: normalizeNested(item.lrmUrlAdrList),
    locationMapUrls: normalizeNested(item.lmapUrlAdrList),
    dueDiligenceBasics: compactObject({
      areas: normalizeNested(item.sqmsList),
      appraisals: normalizeNested(item.apslEvlClgList),
      leases: normalizeNested(item.leasInfList),
      registrySummary: normalizeNested(item.rgstPrmrInfList),
      distributionClaims: normalizeNested(item.dtbtRqrMtrsList),
      occupancy: normalizeNested(item.ocpyRelList),
      publicAuctionPropertyStatement: normalizeNested(item.papsInf),
      corrections: normalizeNested(item.crtnLstClgList),
    }),
  });
  return includeRaw ? { ...normalized, raw: item } : normalized;
}

export function normalizeBidResult(item: JsonObject, includeRaw = false): JsonObject {
  const normalized = {
    ...normalizeProperty(item, false),
    winningBidPriceWon: asNumber(item.scfbAmt),
    openedAt: formatDateTime(item.cltrOpbdDt),
    appraisalToWinningBidRatioPercent: asNumber(item.apslPrcCtrsScfbPrcRto),
    minimumToWinningBidRatioPercent: asNumber(item.lowstBidCtrsScfbPrcRto),
    validBidderCount: asNumber(item.vldBddrNope),
    invalidBidderCount: asNumber(item.nfctBddrNope),
  };
  return includeRaw ? { ...normalized, raw: item } : normalized;
}

export async function searchProperties(
  params: Record<string, QueryValue>,
  includeRaw = false,
): Promise<JsonObject> {
  const response = await requestOnbid('propertyList', params, 60_000);
  return {
    totalCount: response.totalCount,
    pageNo: response.pageNo,
    numOfRows: response.numOfRows,
    returnedCount: response.items.length,
    items: response.items.map((item) => normalizeProperty(item, includeRaw)),
  };
}

export async function getPropertyDetail(
  params: Record<string, QueryValue>,
  includeRaw = false,
): Promise<JsonObject> {
  const response = await requestOnbid('propertyDetail', params, 5 * 60_000);
  return {
    totalCount: response.totalCount,
    returnedCount: response.items.length,
    items: response.items.map((item) => normalizeProperty(item, includeRaw)),
  };
}

export async function searchBidResults(
  params: Record<string, QueryValue>,
  includeRaw = false,
): Promise<JsonObject> {
  const response = await requestOnbid('bidResultList', params, 5 * 60_000);
  return {
    totalCount: response.totalCount,
    pageNo: response.pageNo,
    numOfRows: response.numOfRows,
    returnedCount: response.items.length,
    items: response.items.map((item) => normalizeBidResult(item, includeRaw)),
  };
}

export async function validateServiceKey(): Promise<JsonObject> {
  const result = await requestOnbid(
    'propertyList',
    {
      pageNo: 1,
      numOfRows: 1,
      resultType: 'json',
      prptDivCd: '0007',
      pvctTrgtYn: 'N',
    },
    10_000,
  );
  return {
    valid: true,
    service: '차세대 온비드 부동산 물건목록 조회서비스',
    accessible: true,
    sampleCount: result.items.length,
  };
}
