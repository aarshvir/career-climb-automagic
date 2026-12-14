import { Helmet } from 'react-helmet-async';
import { useLocation } from 'react-router-dom';
import { publicPage, shareImageOverride, SITE_ORIGIN } from '@/lib/public-route-manifest';

const fallbackTitle = 'Jobvance — automate your job search';
const fallbackDescription = 'Create your account, upload or build your CV and choose your job preferences. Set a recurring search from connected sources, then review jobs and prepared CVs in your dashboard.';
const image = `${SITE_ORIGIN}/og-job-loop-account.png`;
const imageAlt = 'Automated Job Loop: create your account, add your CV, set your search schedule and review jobs and prepared CVs.';

/** Always mounted so title-only private routes retain the common share image.
 * Page Helmets may override specific fields without leaving static duplicates. */
export default function SiteShareMetadata() {
  const { pathname } = useLocation();
  const page = publicPage(pathname);
  const override = shareImageOverride(pathname);
  const title = page?.title ?? fallbackTitle;
  const description = page?.description ?? fallbackDescription;
  return <Helmet>
    <title>{title}</title><meta name="description" content={description} />
    <meta property="og:title" content={title} /><meta property="og:description" content={description} />
    <meta property="og:url" content={SITE_ORIGIN + pathname} /><meta property="og:type" content={page?.kind === 'guide' ? 'article' : 'website'} />
    <meta property="og:image" content={override?.url ?? image} /><meta property="og:image:alt" content={override?.alt ?? imageAlt} />
    <meta name="twitter:card" content="summary_large_image" /><meta name="twitter:title" content={title} /><meta name="twitter:description" content={description} />
    <meta name="twitter:image" content={override?.url ?? image} /><meta name="twitter:image:alt" content={override?.alt ?? imageAlt} />
  </Helmet>;
}
