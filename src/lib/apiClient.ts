import { User } from 'firebase/auth';
import { auth } from './firebase';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorResponse(res: Response, fallbackMessage: string): Promise<ApiError> {
  let errMsg = `${fallbackMessage} (${res.status})`;
  let errCode: string | undefined;
  try {
    const errBody = await res.json();
    if (errBody && typeof errBody === 'object') {
      if (typeof errBody.code === 'string') {
        errCode = errBody.code;
      }
      if (errBody.error) {
        errMsg =
          typeof errBody.error === 'string' ? errBody.error : JSON.stringify(errBody.error);
      }
    }
  } catch {
    // ignore non-json error body
  }
  return new ApiError(errMsg, res.status, errCode);
}

async function fetchWithFirebaseToken(
  path: string,
  options: RequestInit,
  user: User,
  forceRefresh = false
): Promise<Response> {
  const expectedUid = user.uid;
  const token = await user.getIdToken(forceRefresh);

  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (!auth.currentUser || auth.currentUser.uid !== expectedUid) {
    throw new ApiError('Authentication state changed during request.', 401, 'AUTH_CHANGED');
  }

  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  return fetch(path, { ...options, headers });
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Authentication required. Please sign in.', 401, 'UNAUTHENTICATED');
  }

  const expectedUid = user.uid;
  let res = await fetchWithFirebaseToken(path, options, user, false);

  // If token just expired or was stale, attempt a single forced token refresh while same user is active
  if (res.status === 401 && !options.signal?.aborted && auth.currentUser?.uid === expectedUid) {
    res = await fetchWithFirebaseToken(path, options, auth.currentUser, true);
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Request failed');
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export async function apiDownload(path: string, filename: string, signal?: AbortSignal) {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Authentication required.', 401, 'UNAUTHENTICATED');
  }

  const expectedUid = user.uid;
  const options: RequestInit = signal ? { signal } : {};
  let res = await fetchWithFirebaseToken(path, options, user, false);

  if (res.status === 401 && !signal?.aborted && auth.currentUser?.uid === expectedUid) {
    res = await fetchWithFirebaseToken(path, options, auth.currentUser, true);
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Export failed');
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

