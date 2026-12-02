import { defineContentScript } from 'wxt/utils/define-content-script';

export default defineContentScript({
  registration: 'runtime',
  main() {
    document.documentElement.dataset.phase0Injection = 'yes';
  },
});
