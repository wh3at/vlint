export async function raceWithTimeout<const T extends readonly Promise<unknown>[], U>(
  contenders: T,
  timeoutMs: number,
  timeoutValue: U,
): Promise<Awaited<T[number] | U>> {
  const timeout = Promise.withResolvers<U>();
  const timer = setTimeout(() => timeout.resolve(timeoutValue), timeoutMs);
  try {
    return await Promise.race([...contenders, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}
