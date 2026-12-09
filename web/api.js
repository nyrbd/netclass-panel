'use strict';

async function netclassRequest(path, body, {binary = false, timeout = 70000} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const options = {credentials: 'same-origin', cache: 'no-store', signal: controller.signal};
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = {'Content-Type': 'application/json'};
      options.body = JSON.stringify(body);
    }
    const res = await fetch('/api/' + path, options);
    if (res.ok && binary) {
      if (res.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/octet-stream') {
        throw new Error('Сервер PKT файлын қайтара алмады. Қайталап көріңіз.');
      }
      const blob = await res.blob();
      if (!blob.size) throw new Error('Жүктелген PKT файлы бос.');
      return blob;
    }
    const text = await res.text();
    let data;
    if (text.trim()) {
      try { data = JSON.parse(text); } catch { /* A proxy can return HTML or plain text. */ }
    }
    if (!res.ok) {
      const message = typeof data?.error === 'string' && data.error.trim()
        ? data.error : 'Сервер сұрауды орындай алмады (HTTP ' + res.status + ').';
      const error = new Error(message);
      error.status = res.status;
      throw error;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(text.trim() ? 'Сервер жауабының пішімі жарамсыз.' : 'Серверден бос жауап келді.');
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Сервердің жауап беру уақыты аяқталды.');
    if (error instanceof TypeError) throw new Error('Сервермен байланыс орнатылмады.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
