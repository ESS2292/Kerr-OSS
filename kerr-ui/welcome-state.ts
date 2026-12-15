export const WELCOME_KEY = "kerr.welcomed";

export const welcomeDue = (): boolean => {
  try { return localStorage.getItem(WELCOME_KEY) !== "1"; } catch { return false; }
};
