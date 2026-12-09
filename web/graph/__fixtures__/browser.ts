import { mount } from 'svelte';
import BrowserFixture from './BrowserFixture.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing browser fixture target');
const app = mount(BrowserFixture, { target });
export default app;
