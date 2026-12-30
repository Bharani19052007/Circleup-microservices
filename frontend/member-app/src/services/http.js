import axios from "axios";
import { useAuthStore } from "../store/authStore.js";

export const SERVICE_URLS = {
  auth: import.meta.env?.VITE_AUTH_API_URL || "http://localhost:5001/api/auth",
  group: import.meta.env?.VITE_GROUP_API_URL || "http://localhost:3002",
  location: import.meta.env?.VITE_LOCATION_API_URL || "http://localhost:5000",
  media: import.meta.env?.VITE_MEDIA_API_URL || "http://localhost:5004/api/media",
  messaging: import.meta.env?.VITE_MESSAGING_API_URL || "http://localhost:5005/api/messaging",
  messagingWs: import.meta.env?.VITE_MESSAGING_WS_URL || "http://localhost:5005",
  expense: import.meta.env?.VITE_EXPENSE_API_URL || "http://localhost:5006/api/expenses",
  payment: import.meta.env?.VITE_PAYMENT_API_URL || "http://localhost:5007/api/payments",
};

const SKIP_REFRESH_PATHS = ["/login", "/register", "/refresh", "/forgot-password", "/reset-password", "/oauth/"];
let refreshInFlight = null;

export async function refreshAccessToken() {
  const { refreshToken, setSession, clearSession } = useAuthStore.getState();
  if (!refreshToken) {
    clearSession();
    return null;
  }

  if (!refreshInFlight) {
    refreshInFlight = axios
      .post(`${SERVICE_URLS.auth}/refresh`, { refresh_token: refreshToken })
      .then((res) => {
        const session = res.data?.data?.session;
        const user = res.data?.data?.user;
        if (!session?.access_token) {
          throw new Error("Missing refreshed access token");
        }
        setSession({
          accessToken: session.access_token,
          refreshToken: session.refresh_token || refreshToken,
          user: user || useAuthStore.getState().user,
        });
        return session.access_token;
      })
      .catch((err) => {
        clearSession();
        throw err;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }

  return refreshInFlight;
}

function createServiceClient(baseURL, timeout = 12_000) {
  const client = axios.create({
    baseURL,
    timeout,
  });

  client.interceptors.request.use((config) => {
    const token = useAuthStore.getState().accessToken;
    if (token && !config.headers?.Authorization) {
      config.headers = config.headers ?? {};
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const original = error?.config;
      const status = error?.response?.status;
      const reqUrl = String(original?.url || "");
      const shouldSkip = SKIP_REFRESH_PATHS.some((path) => reqUrl.includes(path));

      if (status === 401 && original && !original._retry && !shouldSkip) {
        original._retry = true;
        try {
          const newToken = await refreshAccessToken();
          if (newToken) {
            original.headers = original.headers ?? {};
            original.headers.Authorization = `Bearer ${newToken}`;
            return client(original);
          }
        } catch {
          return Promise.reject(error);
        }
      }

      return Promise.reject(error);
    }
  );

  return client;
}

export const authHttp = createServiceClient(SERVICE_URLS.auth);
export const groupHttp = createServiceClient(SERVICE_URLS.group);
export const locationHttp = createServiceClient(SERVICE_URLS.location);
export const mediaHttp = createServiceClient(SERVICE_URLS.media, 30_000);
export const messagingHttp = createServiceClient(SERVICE_URLS.messaging);
export const expenseHttp = createServiceClient(SERVICE_URLS.expense);
export const paymentHttp = createServiceClient(SERVICE_URLS.payment, 30_000);
