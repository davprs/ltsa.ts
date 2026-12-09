export type Route =
  | { readonly name: 'home' }
  | { readonly name: 'guide'; readonly lesson?: string }
  | { readonly name: 'workbench'; readonly example?: string; readonly target?: string; readonly lesson?: string };

export function routeFromHash(hash: string): Route {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const [path = '/', query = ''] = raw.split('?');
  const parameters = new URLSearchParams(query);
  if (path === '/guide') return { name: 'guide', ...(parameters.get('lesson') ? { lesson: parameters.get('lesson')! } : {}) };
  if (path === '/workbench') {
    return {
      name: 'workbench',
      ...(parameters.get('example') ? { example: parameters.get('example')! } : {}),
      ...(parameters.get('target') ? { target: parameters.get('target')! } : {}),
      ...(parameters.get('lesson') ? { lesson: parameters.get('lesson')! } : {}),
    };
  }
  return { name: 'home' };
}

export function href(route: Route): string {
  if (route.name === 'home') return '#/';
  if (route.name === 'guide') return `#/guide${route.lesson ? `?lesson=${encodeURIComponent(route.lesson)}` : ''}`;
  const parameters = new URLSearchParams();
  if (route.example) parameters.set('example', route.example);
  if (route.target) parameters.set('target', route.target);
  if (route.lesson) parameters.set('lesson', route.lesson);
  return `#/workbench${parameters.size ? `?${parameters}` : ''}`;
}
