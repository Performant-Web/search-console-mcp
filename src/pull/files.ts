// Google's answers turned into the files of one day's folder. Pure. Every
// file is deterministic for the same answers (rows are sorted), so pulling a
// day twice changes nothing in git.

import type { SearchAnalyticsRow, SitemapEntry } from '../google';

const METRICS = [ 'clicks', 'impressions', 'ctr', 'position' ] as const;

type Cell = string | number | null | undefined;

function cell( value: Cell ): string {
	if ( value === null || value === undefined ) {
		return '';
	}
	const s = String( value );
	return /[",\n\r]/.test( s ) ? `"${ s.replace( /"/g, '""' ) }"` : s;
}

export function csv( header: readonly string[], rows: Cell[][] ): string {
	return [ header, ...rows ].map( ( row ) => row.map( cell ).join( ',' ) ).join( '\n' ) + '\n';
}

// One breakdown (by page, by query, …): the dimension columns, then
// clicks, impressions, ctr, position, as Google gave them. Most clicks
// first, then most impressions, then by key, so ties never reorder.
export function analyticsCsv( dimensions: readonly string[], rows: SearchAnalyticsRow[] = [] ): string {
	const sorted = [ ...rows ].sort( ( a, b ) =>
		b.clicks - a.clicks || b.impressions - a.impressions || ( a.keys ?? [] ).join( '\u0000' ).localeCompare( ( b.keys ?? [] ).join( '\u0000' ), 'en' ) );
	return csv( [ ...dimensions, ...METRICS ], sorted.map( ( r ) => [ ...dimensions.map( ( _, i ) => r.keys?.[ i ] ?? '' ), r.clicks, r.impressions, r.ctr, r.position ] ) );
}

// The property's totals for the day (what the Performance report shows),
// which the per-page and per-query rows do not add up to: Google withholds
// rare queries. A day with nothing is a row of zeros with no ctr or position.
export function totalsCsv( date: string, row?: SearchAnalyticsRow ): string {
	return csv( [ 'date', ...METRICS ], [ row && row.impressions > 0 ? [ date, row.clicks, row.impressions, row.ctr, row.position ] : [ date, row?.clicks ?? 0, 0, '', '' ] ] );
}

export const BREAKDOWNS = [
	{ file: 'pages.csv', dimensions: [ 'page' ] },
	{ file: 'queries.csv', dimensions: [ 'query' ] },
	{ file: 'page-query.csv', dimensions: [ 'page', 'query' ] },
	{ file: 'devices.csv', dimensions: [ 'device' ] },
	{ file: 'countries.csv', dimensions: [ 'country' ] },
] as const;

export interface Inspection {
	url: string;
	inspectedAt: string;
	// Google's urlInspection.index.inspect answer, or the error it gave.
	result?: unknown;
	error?: string;
}

const INSPECTION_HEADER = [
	'url', 'inspected_at', 'verdict', 'coverage_state', 'indexing_state', 'robots_txt_state', 'page_fetch_state',
	'last_crawl_time', 'crawled_as', 'google_canonical', 'user_canonical', 'in_sitemaps', 'referring_urls',
	'rich_results_verdict', 'rich_results_types', 'inspection_link', 'error',
] as const;

interface InspectionResult {
	inspectionResult?: {
		inspectionResultLink?: string;
		indexStatusResult?: {
			verdict?: string; coverageState?: string; indexingState?: string; robotsTxtState?: string; pageFetchState?: string;
			lastCrawlTime?: string; crawledAs?: string; googleCanonical?: string; userCanonical?: string;
			sitemap?: string[]; referringUrls?: string[];
		};
		richResultsResult?: { verdict?: string; detectedItems?: { richResultType?: string }[] };
	};
}

export function inspectionsCsv( inspections: Inspection[] ): string {
	const rows = [ ...inspections ].sort( ( a, b ) => a.url.localeCompare( b.url, 'en' ) ).map( ( i ) => {
		const r = ( i.result as InspectionResult | undefined )?.inspectionResult;
		const index = r?.indexStatusResult;
		const rich = r?.richResultsResult;
		return [
			i.url, i.inspectedAt, index?.verdict, index?.coverageState, index?.indexingState, index?.robotsTxtState, index?.pageFetchState,
			index?.lastCrawlTime, index?.crawledAs, index?.googleCanonical, index?.userCanonical, index?.sitemap?.length ?? ( index ? 0 : '' ),
			index?.referringUrls?.length ?? ( index ? 0 : '' ), rich?.verdict,
			[ ...new Set( ( rich?.detectedItems ?? [] ).map( ( d ) => d.richResultType ).filter( Boolean ) ) ].sort().join( ' | ' ),
			r?.inspectionResultLink, i.error,
		];
	} );
	return csv( INSPECTION_HEADER, rows );
}

export interface SitemapUrl {
	loc: string;
	lastmod?: string;
	sitemap: string;
}

export function sitemapUrlsCsv( urls: SitemapUrl[] ): string {
	const rows = [ ...urls ].sort( ( a, b ) => a.loc.localeCompare( b.loc, 'en' ) || a.sitemap.localeCompare( b.sitemap, 'en' ) );
	return csv( [ 'url', 'lastmod', 'sitemap' ], rows.map( ( u ) => [ u.loc, u.lastmod, u.sitemap ] ) );
}

// Google's sitemaps.list answer as it came, with the entries in a stable order.
export function sitemapsJson( sitemaps: SitemapEntry[] = [] ): string {
	const sorted = [ ...sitemaps ].sort( ( a, b ) => String( a.path ).localeCompare( String( b.path ), 'en' ) );
	return JSON.stringify( { sitemap: sorted }, null, '\t' ) + '\n';
}
