import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authService } from "../services/authService";
import { useAuthStore } from "../store/authStore";
import { useEffect } from "react";

export function useAuthSession() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const setProfile = useAuthStore((s) => s.setProfile);
  const clearSession = useAuthStore((s) => s.clearSession);
  const queryClient = useQueryClient();

  const profileQuery = useQuery({
    queryKey: ["auth", "me", accessToken],
    queryFn: () => authService.getMe(),
    enabled: Boolean(accessToken),
    retry: false,
  });

  useEffect(() => {
    if (profileQuery.data) {
      setProfile(profileQuery.data);
    }
  }, [profileQuery.data, setProfile]);

  useEffect(() => {
    if (profileQuery.error?.response?.status === 401 || profileQuery.error?.response?.status === 403) {
      clearSession();
      queryClient.clear();
    }
  }, [profileQuery.error, clearSession, queryClient]);

  return {
    isAuthenticated: Boolean(accessToken),
    isLoadingProfile: Boolean(accessToken) && profileQuery.isLoading,
    user: profileQuery.data || profile || user,
    profile: profileQuery.data || profile,
    refetchProfile: profileQuery.refetch,
  };
}
