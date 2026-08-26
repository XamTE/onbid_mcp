import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OnbidApiError,
  buildOnbidUrl,
  normalizeBidResult,
  normalizeProperty,
  parseOnbidResponse,
} from './provider';

test('buildOnbidUrl encodes the decoded service key exactly once', () => {
  const url = buildOnbidUrl('propertyList', 'abc+/=', {
    pageNo: 1,
    numOfRows: 20,
    resultType: 'json',
  });
  assert.equal(url.searchParams.get('serviceKey'), 'abc+/=');
  assert.match(url.toString(), /serviceKey=abc%2B%2F%3D/);
});

test('parseOnbidResponse reads a standard response and item array', () => {
  const parsed = parseOnbidResponse({
    response: {
      header: { resultCode: '00', resultMsg: 'NORMAL SERVICE' },
      body: {
        totalCount: 2,
        pageNo: 1,
        numOfRows: 20,
        items: { item: [{ cltrMngNo: 'A' }, { cltrMngNo: 'B' }] },
      },
    },
  });
  assert.equal(parsed.totalCount, 2);
  assert.deepEqual(parsed.items.map((item) => item.cltrMngNo), ['A', 'B']);
});

test('parseOnbidResponse maps public data gateway errors', () => {
  assert.throws(
    () => parseOnbidResponse({
      OpenAPI_ServiceResponse: {
        cmmMsgHeader: {
          errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
          returnAuthMsg: '등록되지 않은 서비스키',
          returnReasonCode: '30',
        },
      },
    }, 403),
    (error) => error instanceof OnbidApiError && error.code === '30' && error.status === 403,
  );
});

test('normalizers expose prices, share flag, and bid result without losing raw opt-in', () => {
  const item = {
    cltrMngNo: '2026-1',
    onbidCltrNm: '테스트 토지',
    apslEvlAmt: '100,000,000',
    frstBidPrc: '70,000,000',
    alcYn: 'Y',
    scfbAmt: '80,000,000',
    vldBddrNope: '3',
  };
  const property = normalizeProperty(item);
  assert.equal(property.appraisedValueWon, 100_000_000);
  assert.equal(property.partialShare, 'Y');
  const result = normalizeBidResult(item, true);
  assert.equal(result.winningBidPriceWon, 80_000_000);
  assert.equal(result.validBidderCount, 3);
  assert.deepEqual(result.raw, item);
});
