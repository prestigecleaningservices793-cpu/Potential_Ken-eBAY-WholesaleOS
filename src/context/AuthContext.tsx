import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { User, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import { ApiError, apiFetch } from '../lib/apiClient';

export interface DbUserProfile {
  user: {
    id: number;
    uid: string;
    email: string;
    displayName: string | null;
    roleName: string;
    permissions?: string[];
    approvalLimitGbp: string;
    isActive?: boolean;
  };
  profile: {
    companyName: string;
    jobTitle: string;
    timezone: string;
    notificationPreferences: Record<string, boolean>;
  } | null;
  businessRules: Record<string, unknown>;
}

export interface AuthContextValue {
  firebaseUser: User | null;
  profile: DbUserProfile | null;
  loading: boolean;
  syncingProfile: boolean;
  signingIn: boolean;
  authError: string | null;
  profileError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  logout: () => Promise<boolean>;
  refreshProfile: () => Promise<DbUserProfile | null>;
  clearErrors: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function formatFirebaseAuthError(error: unknown, fallback: string): string {
  if (error instanceof FirebaseError) {
    switch (error.code) {
      case 'auth/popup-closed-by-user':
        return 'Google sign-in popup was closed before completion.';
      case 'auth/cancelled-popup-request':
        return 'Another sign-in request superseded this popup. Please try again.';
      case 'auth/popup-blocked':
        return 'Sign-in popup was blocked by your browser. Please allow popups for this site.';
      case 'auth/network-request-failed':
        return 'Network error communicating with authentication service. Check your connection.';
      case 'auth/user-disabled':
        return 'This Google account has been disabled by an administrator.';
      case 'auth/unauthorized-domain':
        return 'This domain is not authorized for Firebase Google Sign-In.';
      case 'auth/account-exists-with-different-credential':
        return 'An account already exists with the same email under a different sign-in method.';
      default:
        return error.message || fallback;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<DbUserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeUidRef = useRef<string | null>(null);
  const syncSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const cancelPendingSync = useCallback(() => {
    syncSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const syncProfileForUser = useCallback(
    async (user: User): Promise<DbUserProfile | null> => {
      cancelPendingSync();
      const seq = syncSeqRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (mountedRef.current) {
        setSyncingProfile(true);
        setProfileError(null);
      }

      try {
        // Explicitly obtain a valid Firebase ID token before calling backend /api/me
        await user.getIdToken();
        if (!mountedRef.current || seq !== syncSeqRef.current || controller.signal.aborted) {
          return null;
        }

        const data = await apiFetch<DbUserProfile>('/api/me', {
          signal: controller.signal,
        });

        // Guard against stale async completion after account switch or logout
        if (
          !mountedRef.current ||
          seq !== syncSeqRef.current ||
          controller.signal.aborted ||
          auth.currentUser?.uid !== user.uid ||
          data.user.uid !== user.uid
        ) {
          return null;
        }

        setProfile(data);
        setProfileError(null);
        return data;
      } catch (err) {
        if (isAbortError(err)) {
          return null;
        }
        if (
          !mountedRef.current ||
          seq !== syncSeqRef.current ||
          auth.currentUser?.uid !== user.uid
        ) {
          return null;
        }

        setProfile(null);
        if (err instanceof ApiError && err.status === 401) {
          setProfileError(
            'Your session token could not be verified by the backend. Please sign in again.'
          );
        } else if (err instanceof ApiError && err.status === 403) {
          setProfileError(err.message);
        } else {
          setProfileError(
            err instanceof Error
              ? err.message
              : 'Failed to synchronize your profile with the backend database.'
          );
        }
        return null;
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (mountedRef.current && seq === syncSeqRef.current) {
          setSyncingProfile(false);
        }
      }
    },
    [cancelPendingSync]
  );

  useEffect(() => {
    mountedRef.current = true;
    let initialResolved = false;

    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!mountedRef.current) return;

        const prevUid = activeUidRef.current;
        const nextUid = user?.uid ?? null;

        // Immediately clear previous user's profile whenever authentication state or account changes
        if (prevUid !== nextUid || !user) {
          cancelPendingSync();
          setProfile(null);
          setProfileError(null);
        }

        activeUidRef.current = nextUid;
        setFirebaseUser(user);

        if (user) {
          setAuthError(null);
          await syncProfileForUser(user);
        } else {
          setSyncingProfile(false);
        }

        if (mountedRef.current && !initialResolved) {
          initialResolved = true;
          setLoading(false);
        } else if (mountedRef.current) {
          setLoading(false);
        }
      },
      (err) => {
        if (!mountedRef.current) return;
        cancelPendingSync();
        activeUidRef.current = null;
        setFirebaseUser(null);
        setProfile(null);
        setAuthError(formatFirebaseAuthError(err, 'Authentication listener failed.'));
        setLoading(false);
      }
    );

    return () => {
      mountedRef.current = false;
      cancelPendingSync();
      unsubscribe();
    };
  }, [cancelPendingSync, syncProfileForUser]);

  const refreshProfile = useCallback(async (): Promise<DbUserProfile | null> => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      if (mountedRef.current) {
        setProfile(null);
      }
      return null;
    }
    return syncProfileForUser(currentUser);
  }, [syncProfileForUser]);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    if (signingIn) return false;
    if (mountedRef.current) {
      setAuthError(null);
      setProfileError(null);
      setSigningIn(true);
    }
    try {
      await signInWithPopup(auth, googleAuthProvider);
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setAuthError(formatFirebaseAuthError(err, 'Google Sign-In failed.'));
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setSigningIn(false);
      }
    }
  }, [signingIn]);

  const logout = useCallback(async (): Promise<boolean> => {
    cancelPendingSync();
    if (mountedRef.current) {
      setAuthError(null);
      setProfileError(null);
      setProfile(null);
    }
    try {
      await signOut(auth);
      activeUidRef.current = null;
      if (mountedRef.current) {
        setFirebaseUser(null);
        setProfile(null);
      }
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setAuthError(formatFirebaseAuthError(err, 'Failed to sign out cleanly.'));
      }
      return false;
    }
  }, [cancelPendingSync]);

  const clearErrors = useCallback(() => {
    if (mountedRef.current) {
      setAuthError(null);
      setProfileError(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      profile,
      loading,
      syncingProfile,
      signingIn,
      authError,
      profileError,
      signInWithGoogle,
      logout,
      refreshProfile,
      clearErrors,
    }),
    [
      firebaseUser,
      profile,
      loading,
      syncingProfile,
      signingIn,
      authError,
      profileError,
      signInWithGoogle,
      logout,
      refreshProfile,
      clearErrors,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

