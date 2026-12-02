import { storage } from 'wxt/utils/storage';

export const draftItem = storage.defineItem<{
  text: string;
  result: string;
  resultLang: string;
}>('session:popup-draft', {
  fallback: { text: '', result: '', resultLang: '' },
});
