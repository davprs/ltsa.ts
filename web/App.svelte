<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Guide from './components/Guide.svelte';
  import Home from './components/Home.svelte';
  import Icon from './components/Icon.svelte';
  import Workbench from './components/Workbench.svelte';
  import { routeFromHash, type Route } from './router';
  import { applyTheme, readTheme, type ThemePreference } from './theme';

  let route: Route = routeFromHash(location.hash);
  let menuOpen = false;
  let theme: ThemePreference = readTheme();
  let main: HTMLElement;

  async function changed() {
    route = routeFromHash(location.hash);
    menuOpen = false;
    await tick();
    main?.focus({ preventScroll: true });
  }

  function cycleTheme() {
    theme = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
    applyTheme(theme);
  }

  onMount(() => {
    applyTheme(theme);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  });
</script>

<svelte:head>
  <title>{route.name === 'home' ? 'LTSA.ts — FSP, made visible' : route.name === 'guide' ? 'Learn FSP — LTSA.ts' : 'Workbench — LTSA.ts'}</title>
</svelte:head>

<a class="skip-link" href="#main-content">Skip to content</a>
<div class="app-shell">
  <header class="site-header">
    <div class="site-header-inner">
      <a class="brand" href="#/">
        <span class="brand-mark" aria-hidden="true"><span></span><i></i><span></span></span>
        <span>LTSA.ts</span>
        <small>LOCAL EDITION</small>
      </a>
      <button class="icon-button mobile-menu" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={menuOpen} on:click={() => menuOpen = !menuOpen}>
        <Icon name={menuOpen ? 'close' : 'menu'} />
      </button>
      <nav class:open={menuOpen} aria-label="Main navigation">
        <a href="#/" aria-current={route.name === 'home' ? 'page' : undefined}>Home</a>
        <a href="#/guide" aria-current={route.name === 'guide' ? 'page' : undefined}>Learn FSP</a>
        <a href="#/workbench" aria-current={route.name === 'workbench' ? 'page' : undefined}>Workbench</a>
      </nav>
      <div class="header-actions">
        <span class="local-status"><i></i> Runs on this device</span>
        <button class="theme-button" on:click={cycleTheme} aria-label={`Theme: ${theme}. Activate to change.`} title={`Theme: ${theme}`}>
          <Icon name={theme === 'dark' ? 'moon' : 'sun'} /><span>{theme}</span>
        </button>
      </div>
    </div>
  </header>

  <main id="main-content" tabindex="-1" bind:this={main}>
    {#if route.name === 'home'}
      <Home />
    {:else if route.name === 'guide'}
      <Guide lesson={route.lesson} />
    {:else}
      <Workbench exampleId={route.example} target={route.target} lesson={route.lesson} />
    {/if}
  </main>

  <footer class="site-footer">
    <span>LTSA.ts · Finite State Processes in your browser</span>
    <span>No account. No server-side analysis. Your source stays yours.</span>
  </footer>
</div>
