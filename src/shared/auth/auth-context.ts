export type AuthSource = "authorizer" | "jwt" | "header" | "none";

export interface AuthContext {
  userId: string;
  email?: string;
  role: string;
  isAdmin: boolean;
  isModerator: boolean;
  isAuthenticated: boolean;
  authSource: AuthSource;
}

export const unauthenticatedContext = (): AuthContext => ({
  userId: "",
  role: "",
  isAdmin: false,
  isModerator: false,
  isAuthenticated: false,
  authSource: "none",
});
