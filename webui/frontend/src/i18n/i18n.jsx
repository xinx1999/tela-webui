import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { writeStorage } from "../shared/storage.js";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  isEnglishReady,
  loadEnglishMessages,
  normalizeLanguage,
  readStoredLanguage,
  translate,
} from "./i18nCore.js";

// Default context value lets components render in Chinese in unit tests that do
// not mount <I18nProvider>.
const I18nContext = createContext({
  lang: DEFAULT_LANGUAGE,
  setLang: () => {},
  t: (source, vars) => translate(DEFAULT_LANGUAGE, source, vars),
  ready: true,
});

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(() => readStoredLanguage());
  const [ready, setReady] = useState(() => isEnglishReady() || readStoredLanguage() !== "en");

  const setLang = useCallback((next) => {
    setLangState(normalizeLanguage(next));
  }, []);

  useEffect(() => {
    if (lang !== "en" || isEnglishReady()) {
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    loadEnglishMessages().then(() => {
      if (!cancelled) setReady(true);
    });
    return () => { cancelled = true; };
  }, [lang]);

  useEffect(() => {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = lang;
    }
    try {
      writeStorage(LANGUAGE_STORAGE_KEY, lang);
    } catch {
      // Storage may be unavailable; language still applies for this session.
    }
  }, [lang]);

  const t = useCallback((source, vars) => translate(lang, source, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t, ready }), [lang, setLang, t, ready]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
