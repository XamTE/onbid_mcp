import { AsyncLocalStorage } from 'node:async_hooks';

const serviceKeyStorage = new AsyncLocalStorage<string>();

export function normalizeServiceKey(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('공공데이터포털 서비스 키가 비어 있습니다.');

  if (/%[0-9a-f]{2}/i.test(trimmed)) {
    try {
      return decodeURIComponent(trimmed);
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

export function withServiceKey<T>(key: string, operation: () => T): T {
  return serviceKeyStorage.run(normalizeServiceKey(key), operation);
}

export function getServiceKey(): string {
  const key = serviceKeyStorage.getStore() ?? process.env.ONBID_SERVICE_KEY;
  if (!key?.trim()) {
    throw new Error(
      'ONBID_SERVICE_KEY가 전달되지 않았습니다. 플러그인 설치 시 공공데이터포털 서비스 키를 등록하세요.',
    );
  }
  return normalizeServiceKey(key);
}
