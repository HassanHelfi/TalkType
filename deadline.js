export async function within(promise, milliseconds, fallback) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise(resolve => { timer = setTimeout(() => resolve(fallback), milliseconds); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
