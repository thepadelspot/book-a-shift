
import React, { useState, useEffect, useRef } from 'react';
import AuthContext from './AuthContext';
import { supabase } from './supabaseClient';



const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Id of the user we have already loaded. Supabase re-emits auth events when the tab
  // regains focus (token refresh etc.); those must not replace `user`, or the whole app
  // re-renders behind a loading screen and pages lose their state.
  const loadedUserId = useRef(null);

  useEffect(() => {
    async function fetchAndSetUser(sessionUser) {
      if (!sessionUser) {
        loadedUserId.current = null;
        setUser(null);
        setLoading(false);
        return;
      }
      if (loadedUserId.current === sessionUser.id) {
        // Already loaded (or loading) for this user; the first call sets loading to false.
        return;
      }
      loadedUserId.current = sessionUser.id;
      // Upsert user info
      await supabase.from('users').upsert([
        { id: sessionUser.id, email: sessionUser.email }
      ], { onConflict: ['id'] });
      // Fetch profile info
      const { data: profile } = await supabase
        .from('users')
        .select('firstName, lastName')
        .eq('id', sessionUser.id)
        .single();
      setUser({ ...sessionUser, ...profile });
      setLoading(false);
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      fetchAndSetUser(session?.user);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      fetchAndSetUser(session?.user);
    });
    return () => {
      listener.subscription.unsubscribe();
    };
  }, []);

  const login = async (email, password) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    // user state will be set by the auth listener
  };

  const logout = async () => {
    await supabase.auth.signOut();
    loadedUserId.current = null;
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, login, logout, loading }}>
      {console.log('AuthProvider rendering')}
      {children}
    </AuthContext.Provider>
  );
};

export default AuthProvider;
