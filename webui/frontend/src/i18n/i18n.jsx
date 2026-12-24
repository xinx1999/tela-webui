import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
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
});

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(() => readStoredLanguage());

  const setLang = useCallback((next) => {
    setLangState(normalizeLanguage(next));
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = lang;
    }
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    } catch {
      // Storage may be unavailable; language still applies for this session.
    }
  }, [lang]);

  const t = useCallback((source, vars) => translate(lang, source, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
