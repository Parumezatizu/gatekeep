import { createContext, useContext } from 'react';

export type Lang = 'en' | 'ja';

export interface I18nContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (en: string, ja: string) => string;
}

export const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => undefined,
  t: (en) => en,
});

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
