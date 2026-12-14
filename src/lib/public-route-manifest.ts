import { publicStaticPages, SITE_ORIGIN, type PublicPage } from './public-site-meta.ts';
export { SITE_ORIGIN, type PublicPage } from './public-site-meta.ts';
import { careerGuides } from './career-guides.ts';

/** Document title for a guide: "Title | Jobvance", dropping the suffix when it would pass 60 characters. */
export function guideDocumentTitle(title:string):string { const full=`${title} | Jobvance`; return full.length>60?title:full; }

export const publicPages: PublicPage[] = [
  ...publicStaticPages,
  ...careerGuides.map(guide=>({path:`/guides/${guide.slug}`,kind:'guide' as const,key:guide.slug,title:guideDocumentTitle(guide.title),description:guide.description,modified:guide.updatedAt})),
];

export const clientOnlyPaths = ['/applications','/loop','/onboarding','/feedback','/dashboard','/admin','/admin-original','/admin2','/marketing-admin','/auth','/auth/callback','/auth/forgot-password','/auth/reset'];
export const routeRedirects: Record<string,string> = {
  '/blog':'/guides', '/index.html':'/', '/product':'/job-loop','/jobs':'/job-loop','/pilot':'/job-loop','/resume-management':'/dashboard?tab=cv','/resumes':'/dashboard?tab=cv','/job-preferences':'/dashboard?tab=tailor','/preferences':'/dashboard?tab=tailor','/settings':'/dashboard?tab=billing','/plan-selection':'/pricing','/thank-you':'/dashboard?tab=billing',
};
export function publicPage(path:string): PublicPage | undefined { return publicPages.find(page=>page.path===path); }

/** The one-line comparison has its own preview. All other routes keep the Job Loop artwork. */
export function shareImageOverride(path: string) {
  if (path !== '/cv-check') return undefined;
  return {
    url: `${SITE_ORIGIN}/og-cv-check.png`,
    alt: 'Free CV Check preview before signup. Fictional job ad “Lead weekly sales calls.” CV line “Joined weekly sales calls.” Result “Partly covered”.',
  };
}
export function escapedXml(value:string):string {return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}
/** /check is not listed: it is prerendered for a fast first paint, but guests are sent to the account page, so it is noindex rather than a competing canonical. */
/** Only guides carry a real modified date (their own updatedAt); static pages omit lastmod rather than assert one. */
export function publicSitemap():string {return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+publicPages.filter(page=>page.kind!=='check').map(page=>`<url><loc>${escapedXml(SITE_ORIGIN+page.path)}</loc>${page.modified?`<lastmod>${escapedXml(page.modified)}</lastmod>`:''}</url>`).join('')+'</urlset>';}
