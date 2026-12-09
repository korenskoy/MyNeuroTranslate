import { mount } from 'svelte';
import { localizeDocument } from '../../lib/i18n';
import '../../lib/ui/extension.css';
import './settings.css';
import App from './App.svelte';

localizeDocument();
const target = document.getElementById('app');
if (target) mount(App, { target });
