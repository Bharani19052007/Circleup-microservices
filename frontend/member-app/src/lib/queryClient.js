import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 25_000,
      retry: (failureCount, error) => {
        const status = error?.response?.status;
        if (status && [400, 401, 403, 404, 409, 410, 429].includes(status)) {
          return false;
        }
        return failureCount < 1;
      },
      refetchOnWindowFocus: false,
    },
  },
});
