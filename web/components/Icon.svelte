<script lang="ts">
  export let name: 'arrow' | 'book' | 'check' | 'close' | 'code' | 'download' | 'menu' | 'moon' | 'play' | 'plus' | 'refresh' | 'sun' | 'upload';
  export let size = 18;
  const paths: Record<typeof name, string> = {
    arrow: 'M5 12h14m-5-5 5 5-5 5',
    book: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5zm16 0A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5z',
    check: 'm5 12 4 4L19 6',
    close: 'm6 6 12 12M18 6 6 18',
    code: 'm8 8-4 4 4 4m8-8 4 4-4 4m-3-13-2 18',
    download: 'M12 3v12m-5-5 5 5 5-5M4 19v2h16v-2',
    menu: 'M4 7h16M4 12h16M4 17h16',
    moon: 'M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z',
    play: 'm8 5 11 7-11 7z',
    plus: 'M12 5v14M5 12h14',
    refresh: 'M20 7v5h-5M4 17v-5h5m10.5-3A8 8 0 0 0 5 6.5L4 9m0 6 1 2.5A8 8 0 0 0 19.5 15',
    sun: 'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    upload: 'M12 16V4m-5 5 5-5 5 5M4 19v2h16v-2',
  };
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d={paths[name]} />
</svg>
