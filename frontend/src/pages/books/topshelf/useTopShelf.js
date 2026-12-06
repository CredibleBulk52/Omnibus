import { useCallback, useEffect, useState } from 'react';
import { getJson } from '../booksApi';

// The Top Shelf address keeps the edition chosen (?edition=) as it moves between shelves.
export const withEdition = (params, extra) => {
  const next = new URLSearchParams(extra);
  if (params.get('edition')) next.set('edition', params.get('edition'));
  return '?' + next.toString();
};

// edition: '' (all), 'ebook' or 'audiobook' (2026-12-06, topShelf.js ?edition=).
export function useTopShelf(edition = '') {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const reload = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setState({ data: null, loading: true, error: null });
      try {
        let data;
        try {
          data = await getJson('/api/bookshelf/top-shelf' + (edition ? '?edition=' + encodeURIComponent(edition) : ''), { signal: controller.signal });
        } catch (error) {
          const missing = error.status === 404 || error.message === 'Request failed (404)';
          if (!import.meta.env.DEV || !missing) throw error;
          data = (await import('./topShelf.sample.json')).default;
        }
        if (!data?.stats || !Array.isArray(data.groups)) throw new Error('Top Shelf received an incomplete catalogue.');
        if (!controller.signal.aborted) setState({ data, loading: false, error: null });
      } catch (error) {
        if (!controller.signal.aborted) setState({ data: null, loading: false, error: error.message });
      }
    }
    load();
    return () => controller.abort();
  }, [attempt, edition]);
  return { ...state, reload };
}
