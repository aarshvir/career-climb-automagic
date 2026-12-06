import { describe,it,expect } from 'vitest';
import { publicPages,publicSitemap,clientOnlyPaths,routeRedirects } from '@/lib/public-route-manifest';

describe('public search routes remain distinct and exclude private state',()=>{
  it('includes twenty-one substantive article routes and useful product/help entry points',()=>{
    expect(publicPages.filter(page=>page.kind==='guide')).toHaveLength(21);
    expect(publicPages.map(page=>page.path)).toEqual(expect.arrayContaining(['/check','/job-loop','/help','/walkthroughs','/guides']));
    expect(new Set(publicPages.map(page=>page.path)).size).toBe(publicPages.length);
    expect(new Set(publicPages.map(page=>page.title)).size).toBe(publicPages.length);
    expect(new Set(publicPages.map(page=>page.description)).size).toBe(publicPages.length);
    for(const page of publicPages){expect(page.path).toMatch(/^\/[a-z\d/-]*$/);expect(page.description.length).toBeGreaterThan(70);}
  });
  it('publishes canonical page locations without private/admin/auth/query URLs',()=>{
    const sitemap=publicSitemap();
    // /check is prerendered (noindex, no canonical) because guests are sent to the account page, so it is the one public route the sitemap leaves out.
    const listed=publicPages.filter(page=>page.kind!=='check');
    expect(sitemap.match(/<url>/g)).toHaveLength(listed.length);
    expect(sitemap).not.toContain('<loc>https://jobvance.io/check</loc>');
    for(const path of clientOnlyPaths)expect(sitemap).not.toContain(`<loc>https://jobvance.io${path}</loc>`);
    const locations=[...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(match=>match[1]);
    expect(locations).toHaveLength(listed.length);
    for(const location of locations){expect(location).not.toContain('?');expect(location).not.toContain('#');}
    expect(sitemap).toContain('<loc>https://jobvance.io/guides/cv-check-without-ai</loc><lastmod>2026-11-05</lastmod>');
  });
  it('keeps the drop-off questionnaire page private: a client-only path, never a public page or a sitemap entry',()=>{
    // The production host serves the app shell only for listed client paths and returns 404 for anything else, so /feedback has to be listed.
    expect(clientOnlyPaths).toContain('/feedback');
    expect(clientOnlyPaths).toContain('/onboarding');
    expect(publicPages.some(page=>page.path.startsWith('/feedback'))).toBe(false);
    expect(publicSitemap()).not.toContain('/feedback');
    expect(routeRedirects['/feedback']).toBeUndefined();
  });
  it('lists the public CV Check page for search while the account-gated check stays out',()=>{
    expect(publicPages.find(page=>page.path==='/cv-check')?.kind).toBe('landing');
    expect(publicSitemap()).toContain('<loc>https://jobvance.io/cv-check</loc>');
    expect(publicSitemap()).not.toContain('<loc>https://jobvance.io/check</loc>');
  });
  it('lists the AI tailoring explainer as a public landing page in the sitemap',()=>{
    expect(publicPages.find(page=>page.path==='/truthful-cv-tailoring')).toMatchObject({kind:'landing',key:'truthful-tailoring'});
    expect(publicSitemap()).toContain('<loc>https://jobvance.io/truthful-cv-tailoring</loc>');
  });
  it('redirects the stray /index.html to the home page',()=>{expect(routeRedirects['/index.html']).toBe('/');});
  it('moves old blog and jobs entries to an explanatory public page',()=>{
    expect(routeRedirects['/blog']).toBe('/guides');expect(routeRedirects['/jobs']).toBe('/job-loop');
    expect(routeRedirects['/product']).toBe('/job-loop');
  });
});
