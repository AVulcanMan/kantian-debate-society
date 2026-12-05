/* Small main-thread bridge for the static motion-library worker. */
export function createLibrarySearch({ workerUrl = '/library-worker.js', manifestUrl = '/motion-library/manifest.json' } = {}) {
  const worker = new Worker(workerUrl, { name: 'kds-motion-library' });
  const pending = new Map();
  let requestId = 0;

  worker.addEventListener('message', event => {
    const message = event.data || {};
    const entry = pending.get(message.requestId);
    if (!entry) return;
    pending.delete(message.requestId);
    if (message.type === 'result') entry.resolve(message.data);
    else entry.reject(Object.assign(new Error(message.error?.message || 'The motion library is temporarily unavailable.'), { name: message.error?.name || 'LibraryError' }));
  });

  worker.addEventListener('error', event => {
    const error = new Error(event.message || 'The motion library worker stopped unexpectedly.');
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  });

  const search = (options = {}, { signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new DOMException('Search was cancelled', 'AbortError');
      reject(error);
      return;
    }
    const id = ++requestId;
    const onAbort = () => {
      if (!pending.has(id)) return;
      pending.delete(id);
      worker.postMessage({ type: 'cancel', requestId: id });
      reject(new DOMException('Search was cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      resolve: value => { signal?.removeEventListener('abort', onAbort); resolve(value); },
      reject: error => { signal?.removeEventListener('abort', onAbort); reject(error); },
    });
    worker.postMessage({ type: 'search', requestId: id, manifestUrl, options });
  });

  return {
    search,
    close() {
      for (const entry of pending.values()) entry.reject(new Error('The motion library was closed.'));
      pending.clear();
      worker.terminate();
    },
  };
}
