import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {
  ONBID_ENDPOINTS,
  OnbidApiError,
  getPropertyDetail,
  searchBidResults,
  searchProperties,
  validateServiceKey,
} from './provider';

type JsonObject = Record<string, unknown>;
type QueryValue = string | number | boolean | undefined;

const SERVER_NAME = 'onbid-public-auction-mcp';
const SERVER_VERSION = '0.1.0';
const DISCLAIMER =
  '온비드 공공데이터 API를 이용하는 읽기 전용 참고 도구입니다. 입찰·로그인·결제는 수행하지 않습니다. 실제 의사결정 전 온비드 원문 공고, 감정평가서, 등기, 권리관계, 현황 및 최신 정정·취소 여부를 직접 확인하세요.';
const PROPERTY_TYPES = {
  seizure: '0007',
  state_owned: '0010',
  general_other: '0005',
  obsolete_goods: '0004',
  shared_property: '0002',
  financial_collateral: '0003',
  acquired_property: '0006',
  entrusted_property: '0008',
  public_development: '0011',
  bankruptcy: '0013',
} as const;

function compactObject(input: Record<string, QueryValue>): Record<string, QueryValue> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== ''),
  );
}

function success(data: unknown, sourceUrl?: string, guidance?: JsonObject) {
  const payload = {
    disclaimer: DISCLAIMER,
    ...(sourceUrl ? { source: sourceUrl } : {}),
    ...(guidance ? { guidance } : {}),
    data,
  };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errorResult(error: unknown) {
  const apiError = error instanceof OnbidApiError ? error : undefined;
  const code = apiError?.code ?? 'UPSTREAM_ERROR';
  const knownMessages: Record<string, string> = {
    '20': '서비스 접근이 거부되었습니다. 공공데이터포털에서 해당 온비드 API 활용신청 상태를 확인하세요.',
    '22': '하루 호출 한도를 초과했습니다. 공공데이터포털의 활용 한도 또는 다음 초기화 시점을 확인하세요.',
    '23': '등록된 서비스 키의 호출 한도를 초과했습니다.',
    '30': '등록되지 않은 서비스 키입니다. 일반 인증키(Encoding 또는 Decoding)를 다시 확인하세요.',
  };
  const message = knownMessages[code] ?? apiError?.message ?? (error instanceof Error ? error.message : String(error));
  const payload = {
    error: { code, message },
    disclaimer: DISCLAIMER,
    recovery:
      '공공데이터포털에서 목록·상세·입찰결과 API를 각각 활용신청했는지 확인하고, ONBID_SERVICE_KEY 값을 갱신한 뒤 Codex를 다시 시작하세요.',
  };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function compactDate(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length !== 8) throw new Error('날짜는 YYYY-MM-DD 또는 YYYYMMDD 형식이어야 합니다.');
  return digits;
}

function assertDateRange(from: string, to: string): void {
  const start = new Date(`${from.slice(0, 4)}-${from.slice(4, 6)}-${from.slice(6, 8)}T00:00:00Z`);
  const end = new Date(`${to.slice(0, 4)}-${to.slice(4, 6)}-${to.slice(6, 8)}T00:00:00Z`);
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  if (!Number.isFinite(days) || days < 0) throw new Error('조회 종료일은 시작일보다 빠를 수 없습니다.');
  if (days > 366) throw new Error('입찰결과는 호출량 보호를 위해 한 번에 최대 366일까지만 조회할 수 있습니다.');
}

const pagingFields = {
  page: z.number().int().min(1).optional().default(1).describe('페이지 번호.'),
  page_size: z.number().int().min(1).max(100).optional().default(20).describe('페이지당 결과 수, 최대 100.'),
  include_raw: z.boolean().optional().default(false).describe('공식 API 원본 필드를 함께 반환할지 여부.'),
};

export function buildServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        '사용자 본인의 공공데이터포털 키로 온비드 부동산 공매를 읽기 전용 조회합니다. 검색 목록은 후보 탐색용입니다. 가격·면적·권리관계·입찰기간을 답하기 전 get_onbid_property로 상세를 확인하고, 최종 판단은 온비드 원문으로 재확인합니다.',
    },
  );

  server.registerTool(
    'check_onbid_api_key',
    {
      title: '온비드 API 키 확인',
      description: '현재 연결에 제공된 공공데이터포털 서비스 키가 온비드 목록 API에서 동작하는지 1건 조회로 확인합니다.',
      inputSchema: z.object({}),
    },
    async () => {
      try {
        return success(await validateServiceKey(), ONBID_ENDPOINTS.propertyList.sourceUrl);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'get_onbid_codes',
    {
      title: '온비드 검색 코드 안내',
      description: '물건구분, 처분방식, 입찰채널 등 이 MCP가 지원하는 대표 검색 코드를 반환합니다. API 호출을 사용하지 않습니다.',
      inputSchema: z.object({}),
    },
    async () =>
      success({
        propertyTypes: PROPERTY_TYPES,
        disposalMethods: { sale: '0001', lease: '0002' },
        bidChannels: { internet: '0001', field: '0002' },
        yesNo: { yes: 'Y', no: 'N' },
        note: '용도 분류 코드는 온비드 데이터와 공고별로 달라질 수 있으므로 이름 필터와 함께 사용하는 편이 안전합니다.',
      }),
  );

  server.registerTool(
    'search_onbid_properties',
    {
      title: '온비드 부동산 공매 검색',
      description:
        '지역, 물건구분, 용도, 가격, 면적, 지분 여부, 유찰횟수, 입찰기간 등으로 현재 온비드 부동산 공매 후보를 검색합니다. 최종 답변 전 관심 물건은 get_onbid_property로 상세 확인하세요.',
      inputSchema: z.object({
        property_types: z.array(z.enum(Object.keys(PROPERTY_TYPES) as [keyof typeof PROPERTY_TYPES, ...(keyof typeof PROPERTY_TYPES)[]])).optional().describe('물건구분. 생략하면 모든 대표 구분을 조회합니다.'),
        disposal: z.enum(['sale', 'lease']).optional().describe('처분방식: sale=매각, lease=임대.'),
        bid_channel: z.enum(['internet', 'field']).optional().describe('입찰채널: internet=인터넷, field=현장.'),
        private_contract: z.enum(['yes', 'no']).optional().default('no').describe('수의계약 대상 여부. 공식 API 필수값이라 기본 no.'),
        partial_share: z.enum(['yes', 'no']).optional().describe('지분 물건 여부.'),
        province: z.string().optional().describe('시도명. 예: 경기도.'),
        city_district: z.string().optional().describe('시군구명. 예: 수원시 또는 가평군.'),
        town: z.string().optional().describe('읍면동명.'),
        property_name: z.string().optional().describe('물건명 검색어.'),
        use_large_name: z.string().optional().describe('용도 대분류명. 예: 토지.'),
        use_middle_name: z.string().optional().describe('용도 중분류명.'),
        use_small_name: z.string().optional().describe('용도 소분류명.'),
        min_appraisal_won: z.number().nonnegative().optional(),
        max_appraisal_won: z.number().nonnegative().optional(),
        min_first_bid_won: z.number().nonnegative().optional(),
        max_first_bid_won: z.number().nonnegative().optional(),
        min_land_area_m2: z.number().nonnegative().optional(),
        max_land_area_m2: z.number().nonnegative().optional(),
        min_building_area_m2: z.number().nonnegative().optional(),
        max_building_area_m2: z.number().nonnegative().optional(),
        min_failed_count: z.number().int().nonnegative().optional(),
        max_failed_count: z.number().int().nonnegative().optional(),
        bid_from: z.string().optional().describe('입찰 시작일 YYYY-MM-DD 또는 YYYYMMDD.'),
        bid_to: z.string().optional().describe('입찰 종료일 YYYY-MM-DD 또는 YYYYMMDD.'),
        organization_name: z.string().optional(),
        ...pagingFields,
      }),
    },
    async (args) => {
      try {
        const propertyTypes = (args.property_types?.length ? args.property_types : Object.keys(PROPERTY_TYPES) as (keyof typeof PROPERTY_TYPES)[])
          .map((type) => PROPERTY_TYPES[type])
          .join(',');
        const params = compactObject({
          pageNo: args.page,
          numOfRows: args.page_size,
          resultType: 'json',
          prptDivCd: propertyTypes,
          pvctTrgtYn: args.private_contract === 'yes' ? 'Y' : 'N',
          dspsMthodCd: args.disposal === 'sale' ? '0001' : args.disposal === 'lease' ? '0002' : undefined,
          bidDivCd: args.bid_channel === 'internet' ? '0001' : args.bid_channel === 'field' ? '0002' : undefined,
          alcYn: args.partial_share === 'yes' ? 'Y' : args.partial_share === 'no' ? 'N' : undefined,
          lctnSdnm: args.province,
          lctnSggnm: args.city_district,
          lctnEmdNm: args.town,
          onbidCltrNm: args.property_name,
          cltrUsgLclsCtgrNm: args.use_large_name,
          cltrUsgMclsCtgrNm: args.use_middle_name,
          cltrUsgSclsCtgrNm: args.use_small_name,
          apslEvlAmtMin: args.min_appraisal_won,
          apslEvlAmtMax: args.max_appraisal_won,
          frstBidPrcMin: args.min_first_bid_won,
          frstBidPrcMax: args.max_first_bid_won,
          landSqmsMin: args.min_land_area_m2,
          landSqmsMax: args.max_land_area_m2,
          bldSqmsMin: args.min_building_area_m2,
          bldSqmsMax: args.max_building_area_m2,
          usbdNftMin: args.min_failed_count,
          usbdNftMax: args.max_failed_count,
          cltrBidBgngDt: args.bid_from ? compactDate(args.bid_from) : undefined,
          cltrBidEndDt: args.bid_to ? compactDate(args.bid_to) : undefined,
          orgNm: args.organization_name,
        });
        return success(await searchProperties(params, args.include_raw), ONBID_ENDPOINTS.propertyList.sourceUrl, {
          resultType: 'candidate-list',
          requiredFollowUpTool: 'get_onbid_property',
          notice: '목록은 후보 탐색용입니다. 관심 물건은 propertyManagementNumber와 publicAuctionConditionNumber로 상세조회하세요.',
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'get_onbid_property',
    {
      title: '온비드 공매 물건 상세조회',
      description: '물건관리번호로 공매 물건의 상세, 임대차, 등기 요약, 점유, 배분요구, 주의사항, 이미지 등을 조회합니다.',
      inputSchema: z.object({
        property_management_number: z.string().min(1).describe('목록의 propertyManagementNumber(cltrMngNo).'),
        public_auction_condition_number: z.string().optional().describe('목록의 publicAuctionConditionNumber(pbctCdtnNo).'),
        include_raw: z.boolean().optional().default(false),
      }),
    },
    async (args) => {
      try {
        const params = compactObject({
          pageNo: 1,
          numOfRows: 100,
          resultType: 'json',
          cltrMngNo: args.property_management_number,
          pbctCdtnNo: args.public_auction_condition_number,
        });
        return success(await getPropertyDetail(params, args.include_raw), ONBID_ENDPOINTS.propertyDetail.sourceUrl, {
          resultType: 'property-detail',
          verificationRequired: true,
          notice: '상세 API도 참고자료입니다. 실제 입찰 전 온비드 공고 원문과 첨부서류·등기·현황을 확인하세요.',
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'search_onbid_results',
    {
      title: '온비드 부동산 입찰결과 검색',
      description: '개찰일 범위의 부동산 공매 낙찰가, 비율, 유효·무효 입찰자 수 등 입찰결과를 조회합니다.',
      inputSchema: z.object({
        opened_from: z.string().describe('개찰 시작일 YYYY-MM-DD 또는 YYYYMMDD.'),
        opened_to: z.string().describe('개찰 종료일 YYYY-MM-DD 또는 YYYYMMDD. 최대 366일 범위.'),
        property_types: z.array(z.enum(Object.keys(PROPERTY_TYPES) as [keyof typeof PROPERTY_TYPES, ...(keyof typeof PROPERTY_TYPES)[]])).optional(),
        province: z.string().optional(),
        city_district: z.string().optional(),
        town: z.string().optional(),
        property_name: z.string().optional(),
        partial_share: z.enum(['yes', 'no']).optional(),
        disposal: z.enum(['sale', 'lease']).optional(),
        ...pagingFields,
      }),
    },
    async (args) => {
      try {
        const from = compactDate(args.opened_from);
        const to = compactDate(args.opened_to);
        assertDateRange(from, to);
        const propertyTypes = (args.property_types?.length ? args.property_types : Object.keys(PROPERTY_TYPES) as (keyof typeof PROPERTY_TYPES)[])
          .map((type) => PROPERTY_TYPES[type])
          .join(',');
        const params = compactObject({
          pageNo: args.page,
          numOfRows: args.page_size,
          resultType: 'json',
          cltrTypeCd: '0001',
          prptDivCd: propertyTypes,
          opbdDtStart: from,
          opbdDtEnd: to,
          lctnSdnm: args.province,
          lctnSggnm: args.city_district,
          lctnEmdNm: args.town,
          onbidCltrNm: args.property_name,
          alcYn: args.partial_share === 'yes' ? 'Y' : args.partial_share === 'no' ? 'N' : undefined,
          dspsMthodCd: args.disposal === 'sale' ? '0001' : args.disposal === 'lease' ? '0002' : undefined,
        });
        return success(await searchBidResults(params, args.include_raw), ONBID_ENDPOINTS.bidResultList.sourceUrl);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}
