import { useAuthSession } from "../../../hooks/useAuthSession";

export function useAuth() {
  return useAuthSession();
}
