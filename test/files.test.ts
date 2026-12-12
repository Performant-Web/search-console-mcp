import { describe, expect, it } from 'vitest';
import { analyticsCsv, csv, inspectionsCsv, sitemapUrlsCsv, sitemapsJson, totalsCsv } from '../src/pull/files';
import { parseSitemap, readSitemaps } from '../src/pull/sitemap';

describe( 'csv', () => {
	it( 'quotes commas, quotes and line breaks', () => {
		expect( csv( [ 'a', 'b' ], [ [ 'x,y', 'say "hi"' ], [ 'line\nbreak', null ] ] ) ).toBe( 'a,b\n"x,y","say ""hi"""\n"line\nbreak",\n' );
	} );
} );

describe( 'analyticsCsv', () => {
	it( 'writes the dimension columns then the four numbers', () => {
		const out = analyticsCsv( [ 'page', 'query' ], [ { keys: [ 'https://example.com/a', 'cron, wordpress' ], clicks: 2, impressions: 40, ctr: 0.05, position: 7.5 } ] );
		expect( out ).toBe( 'page,query,clicks,impressions,ctr,position\nhttps://example.com/a,"cron, wordpress",2,40,0.05,7.5\n' );
	} );

	it( 'is the same whatever order Google answers in', () => {
		const rows = [
			{ keys: [ 'b' ], clicks: 1, impressions: 5, ctr: 0.2, position: 3 },
			{ keys: [ 'a' ], clicks: 1, impressions: 5, ctr: 0.2, position: 4 },
			{ keys: [ 'c' ], clicks: 3, impressions: 9, ctr: 0.33, position: 1 },
		];
		expect( analyticsCsv( [ 'query' ], rows ) ).toBe( analyticsCsv( [ 'query' ], [ ...rows ].reverse() ) );
		expect( analyticsCsv( [ 'query' ], rows ).split( '\n' ).slice( 1, 4 ).map( ( l ) => l[ 0 ] ) ).toEqual( [ 'c', 'a', 'b' ] );
	} );

	it( 'writes only the header for a day with no rows', () => {
		expect( analyticsCsv( [ 'device' ], undefined ) ).toBe( 'device,clicks,impressions,ctr,position\n' );
	} );
} );

describe( 'totalsCsv', () => {
	it( 'writes the day\'s totals', () => {
		expect( totalsCsv( '2026-12-10', { keys: [ '2026-12-10' ], clicks: 4, impressions: 120, ctr: 0.0333, position: 18.2 } ) ).toBe( 'date,clicks,impressions,ctr,position\n2026-12-10,4,120,0.0333,18.2\n' );
	} );

	it( 'writes zeros and no position for a day with nothing', () => {
		expect( totalsCsv( '2026-12-10' ) ).toBe( 'date,clicks,impressions,ctr,position\n2026-12-10,0,0,,\n' );
	} );
} );

describe( 'inspectionsCsv', () => {
	it( 'flattens Google\'s answer and keeps an error as a row', () => {
		const out = inspectionsCsv( [
			{ url: 'https://example.com/b', inspectedAt: '2026-12-12T11:07:00.000Z', error: 'urlInspection.index.inspect: Google answered 429' },
			{
				url: 'https://example.com/a',
				inspectedAt: '2026-12-12T11:07:00.000Z',
				result: { inspectionResult: {
					inspectionResultLink: 'https://search.google.com/search-console/inspect?resource_id=x',
					indexStatusResult: {
						verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED', pageFetchState: 'SUCCESSFUL',
						lastCrawlTime: '2026-12-09T03:10:00Z', crawledAs: 'MOBILE', googleCanonical: 'https://example.com/a', userCanonical: 'https://example.com/a',
						sitemap: [ 'https://example.com/sitemap.xml' ], referringUrls: [ 'https://example.com/', 'https://example.com/b' ],
					},
					richResultsResult: { verdict: 'PASS', detectedItems: [ { richResultType: 'FAQ' }, { richResultType: 'Breadcrumbs' }, { richResultType: 'FAQ' } ] },
				} },
			},
		] );
		const [ header, a, b ] = out.split( '\n' );
		expect( header ).toBe( 'url,inspected_at,verdict,coverage_state,indexing_state,robots_txt_state,page_fetch_state,last_crawl_time,crawled_as,google_canonical,user_canonical,in_sitemaps,referring_urls,rich_results_verdict,rich_results_types,inspection_link,error' );
		expect( a ).toBe( 'https://example.com/a,2026-12-12T11:07:00.000Z,PASS,Submitted and indexed,INDEXING_ALLOWED,ALLOWED,SUCCESSFUL,2026-12-09T03:10:00Z,MOBILE,https://example.com/a,https://example.com/a,1,2,PASS,Breadcrumbs | FAQ,https://search.google.com/search-console/inspect?resource_id=x,' );
		expect( b ).toBe( 'https://example.com/b,2026-12-12T11:07:00.000Z,,,,,,,,,,,,,,,urlInspection.index.inspect: Google answered 429' );
	} );
} );

describe( 'sitemaps', () => {
	const index = '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://example.com/pages.xml</loc></sitemap></sitemapindex>';
	const pages = '<urlset><url><loc>https://example.com/b?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url><url><loc> https://example.com/a </loc></url></urlset>';

	it( 'reads URLs and child sitemaps', () => {
		expect( parseSitemap( pages ).urls ).toEqual( [ { loc: 'https://example.com/b?x=1&y=2', lastmod: '2026-12-01' }, { loc: 'https://example.com/a' } ] );
		expect( parseSitemap( index ).sitemaps ).toEqual( [ 'https://example.com/pages.xml' ] );
	} );

	it( 'follows an index, and goes on when a file cannot be read', async () => {
		const fetcher = ( async ( url: RequestInfo | URL ) => {
			const u = String( url );
			if ( u.endsWith( '/sitemap.xml' ) ) {
				return new Response( index );
			}
			if ( u.endsWith( '/pages.xml' ) ) {
				return new Response( pages );
			}
			return new Response( 'gone', { status: 404 } );
		} ) as typeof fetch;
		const read = await readSitemaps( [ 'https://example.com/sitemap.xml', 'https://example.com/old.xml' ], fetcher );
		expect( read.urls.map( ( u ) => u.loc ) ).toEqual( [ 'https://example.com/b?x=1&y=2', 'https://example.com/a' ] );
		expect( read.failed ).toEqual( [ 'https://example.com/old.xml (404)' ] );
		expect( sitemapUrlsCsv( read.urls ) ).toBe( 'url,lastmod,sitemap\nhttps://example.com/a,,https://example.com/pages.xml\nhttps://example.com/b?x=1&y=2,2026-12-01,https://example.com/pages.xml\n' );
	} );

	it( 'stops at the file limit', async () => {
		let calls = 0;
		const fetcher = ( async () => {
			calls++;
			return new Response( `<sitemapindex><sitemap><loc>https://example.com/s${ calls }.xml</loc></sitemap></sitemapindex>` );
		} ) as typeof fetch;
		await readSitemaps( [ 'https://example.com/sitemap.xml' ], fetcher, 3 );
		expect( calls ).toBe( 3 );
	} );

	it( 'keeps Google\'s sitemap list as it came, in a stable order', () => {
		expect( JSON.parse( sitemapsJson( [ { path: 'https://example.com/z.xml', errors: '0' }, { path: 'https://example.com/a.xml', isPending: false } ] ) ) )
			.toEqual( { sitemap: [ { path: 'https://example.com/a.xml', isPending: false }, { path: 'https://example.com/z.xml', errors: '0' } ] } );
	} );
} );
