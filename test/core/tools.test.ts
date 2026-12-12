import { beforeEach, describe, expect, it } from 'vitest';
import { forgetTokens } from '../../src/core/google.js';
import { callTool, loadModules, type CallLog } from '../../src/core/index.js';
import { forgetSites } from '../../src/core/search-console/client.js';
import { searchAnalyticsBody } from '../../src/core/search-console/tools.js';
import { InvalidInput } from '../../src/core/tool.js';
import { SITES, SITES_ROUTE, fakeFetch, googleToken, json, serviceAccountKey, sitesList, type FakeFetch } from '../helpers.js';

const NOW = Date.parse( '2026-12-12T11:07:00Z' );
const SITE = 'sc-domain:example.com';
const READ_TOOLS = [ 'sites', 'search_analytics', 'compare_periods', 'page_history', 'top_movers', 'inspect_url', 'sitemaps_list', 'sitemaps_get', 'sitemaps_submit', 'site_info' ];

beforeEach( () => {
	forgetTokens();
	forgetSites();
} );

type Result = Awaited<ReturnType<typeof callTool>>;

async function setup( routes: Parameters<typeof fakeFetch>[ 0 ] = [], settings: { allowWrites?: string | boolean; modules?: string } = {} ): Promise<{ net: FakeFetch; logs: CallLog[]; names: string[]; schemas: Record<string, unknown>[]; call: ( name: string, args: Record<string, unknown> ) => Promise<Result> }> {
	const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ], [ SITES_ROUTE, sitesList() ], ...routes ] );
	const modules = loadModules( { serviceAccountKey: await serviceAccountKey(), fetcher: net.fetch, ...settings } );
	const logs: CallLog[] = [];
	const tools = modules.flatMap( ( m ) => m.tools );
	return { net, logs, names: tools.map( ( t ) => t.name ), schemas: tools.map( ( t ) => t.inputSchema ), call: ( name, args ) => callTool( name, args, { modules, login: 'octocat', log: ( l ) => logs.push( l ), now: () => NOW } ) };
}

const text = ( result: Result ): string => ( result.content[ 0 ] as { text: string } ).text;
const data = ( result: Result ): Record<string, unknown> => JSON.parse( text( result ) ) as Record<string, unknown>;
// The search_analytics request bodies Google received, in order.
const queries = ( net: FakeFetch ): Record<string, unknown>[] => net.to( 'searchAnalytics/query' ).map( ( c ) => c.body as Record<string, unknown> );

describe( 'search_analytics request body', () => {
	it( 'passes every field through unchanged', () => {
		const body = {
			startDate: '2026-11-01', endDate: '2026-11-28', dimensions: [ 'query', 'device' ], type: 'web',
			dimensionFilterGroups: [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: 'https://example.com/guides/past-due-actions' } ] } ],
			aggregationType: 'byPage', rowLimit: 250, startRow: 500, dataState: 'all',
		};
		const sent = searchAnalyticsBody( { siteUrl: SITE, ...structuredClone( body ) }, NOW );
		expect( sent ).toEqual( body );
		// The site is in the URL, never in the body.
		expect( sent ).not.toHaveProperty( 'siteUrl' );
	} );

	it( 'fills only the fields left out', () => {
		expect( searchAnalyticsBody( {}, NOW ) ).toEqual( { startDate: '2026-11-13', endDate: '2026-12-10', type: 'web', rowLimit: 1000 } );
		expect( searchAnalyticsBody( { endDate: '2026-11-30', rowLimit: 5 }, NOW ) ).toEqual( { startDate: '2026-11-03', endDate: '2026-11-30', type: 'web', rowLimit: 5 } );
	} );

	it.each( [
		[ { dimensions: [ 'page', 'keyword' ] }, /^dimensions\[1\]: must be one of date, query, page/ ],
		[ { dimensions: 'page' }, /^dimensions: must be an array/ ],
		[ { startDate: '12/01/2026' }, /^startDate: must be a date as YYYY-MM-DD/ ],
		[ { startDate: '2026-12-05', endDate: '2026-12-01' }, /^startDate: 2026-12-05 is after endDate/ ],
		[ { rowLimit: 30000 }, /^rowLimit: must be a whole number from 1 to 25000/ ],
		[ { startRow: -1 }, /^startRow:/ ],
		[ { type: 'shopping' }, /^type: must be one of web, image/ ],
		[ { dataState: 'fresh' }, /^dataState:/ ],
		[ { aggregationType: 'bySite' }, /^aggregationType:/ ],
		[ { searchType: 'web' }, /^searchType: not a field of search_analytics\. Fields: siteUrl, startDate, endDate/ ],
		[ { dimensionFilterGroups: [ { filters: [ { dimension: 'page', operator: 'like', expression: 'x' } ] } ] }, /^dimensionFilterGroups\[0\]\.filters\[0\]\.operator: must be one of contains/ ],
		[ { dimensionFilterGroups: [ { filters: [ { dimension: 'page' } ] } ] }, /^dimensionFilterGroups\[0\]\.filters\[0\]\.expression: required/ ],
		[ { dimensionFilterGroups: [ { filters: [] } ] }, /^dimensionFilterGroups\[0\]\.filters: must be a non-empty array/ ],
	] )( 'rejects %j naming Google\'s field', ( args, message ) => {
		expect( () => searchAnalyticsBody( args, NOW ) ).toThrow( InvalidInput );
		expect( () => searchAnalyticsBody( args, NOW ) ).toThrow( message );
	} );
} );

describe( 'the tools', () => {
	it( 'are the seven API methods, sites and the three conveniences; sitemaps_delete is off by default', async () => {
		const { names, schemas } = await setup();
		expect( names ).toEqual( READ_TOOLS );
		for ( const schema of schemas ) {
			expect( schema.additionalProperties ).toBe( false );
		}
	} );

	it( 'take siteUrl, every one but sites', async () => {
		const { names, schemas } = await setup( [], { allowWrites: 'true' } );
		names.forEach( ( name, i ) => {
			const schema = schemas[ i ] as { required?: string[]; properties: Record<string, unknown> };
			expect( Boolean( schema.properties.siteUrl ), name ).toBe( name !== 'sites' );
			expect( ( schema.required ?? [] ).includes( 'siteUrl' ), name ).toBe( name !== 'sites' );
		} );
	} );

	it( 'sites lists what the credential can read, as Google answered', async () => {
		const { net, logs, call } = await setup();
		expect( data( await call( 'sites', {} ) ) ).toEqual( { siteEntry: SITES } );
		expect( net.calls.map( ( c ) => c.url ) ).toEqual( [ 'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/webmasters/v3/sites' ] );
		expect( logs[ 0 ] ).toMatchObject( { tool: 'sites', ok: true, google: 200 } );
	} );

	it( 'sends search_analytics to Google for the site asked for and returns its answer as it came', async () => {
		const answer = { rows: [ { keys: [ 'wp cron not running', 'MOBILE' ], clicks: 3, impressions: 90, ctr: 0.0333, position: 8.1 } ], responseAggregationType: 'byPage' };
		const { net, logs, call } = await setup( [ [ 'searchAnalytics/query', json( answer ) ] ] );
		const args = { siteUrl: 'https://shop.example.org/', startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query', 'device' ], dimensionFilterGroups: [ { filters: [ { dimension: 'page', expression: 'https://shop.example.org/guides/past-due-actions' } ] } ] };
		const result = await call( 'search_analytics', args );
		expect( result.isError ).toBeUndefined();
		expect( data( result ) ).toEqual( answer );
		expect( net.to( 'searchAnalytics' )[ 0 ]!.url ).toBe( 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fshop.example.org%2F/searchAnalytics/query' );
		expect( queries( net )[ 0 ] ).toEqual( {
			startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query', 'device' ], type: 'web', rowLimit: 1000,
			dimensionFilterGroups: [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: 'https://shop.example.org/guides/past-due-actions' } ] } ],
		} );
		expect( logs ).toEqual( [ { event: 'tool', tool: 'search_analytics', params: args, login: 'octocat', at: '2026-12-12T11:07:00.000Z', ms: 0, google: 200, ok: true } ] );
	} );

	it( 'pages with startRow', async () => {
		const { net, call } = await setup( [ [ 'searchAnalytics/query', json( { rows: [] } ) ] ] );
		await call( 'search_analytics', { siteUrl: SITE, dimensions: [ 'query' ], rowLimit: 25000, startRow: 25000 } );
		expect( queries( net )[ 0 ] ).toMatchObject( { rowLimit: 25000, startRow: 25000 } );
	} );

	it( 'rejects an invalid request before anything reaches Google', async () => {
		const { net, logs, call } = await setup();
		const result = await call( 'search_analytics', { siteUrl: SITE, dimensions: [ 'keyword' ] } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toMatch( /^Refused\. dimensions\[0\]: must be one of/ );
		expect( net.calls ).toHaveLength( 0 );
		expect( logs[ 0 ] ).toMatchObject( { ok: false, google: 0 } );
	} );
} );

describe( 'a site the credential cannot read', () => {
	const valid: Record<string, Record<string, unknown>> = {
		search_analytics: {}, compare_periods: {}, top_movers: {}, site_info: {}, sitemaps_list: {},
		page_history: { page: 'https://other.com/a' },
		inspect_url: { inspectionUrl: 'https://other.com/a' },
		sitemaps_get: { feedpath: 'https://other.com/sitemap.xml' },
		sitemaps_submit: { feedpath: 'https://other.com/sitemap.xml', confirm: true },
		sitemaps_delete: { feedpath: 'https://other.com/sitemap.xml', confirm: true },
	};

	it( 'is refused by every tool, and nothing is asked of Google about it', async () => {
		const { net, logs, names, call } = await setup( [], { allowWrites: 'true' } );
		const takeSite = names.filter( ( n ) => n !== 'sites' );
		expect( takeSite.sort() ).toEqual( Object.keys( valid ).sort() );
		for ( const name of takeSite ) {
			const result = await call( name, { siteUrl: 'sc-domain:other.com', ...valid[ name ] } );
			expect( result.isError, name ).toBe( true );
			expect( text( result ), name ).toMatch( /^Refused\. siteUrl: "sc-domain:other\.com" is not a property this service account can read/ );
		}
		// Only the sign-in and the list of sites were fetched: no URL names the refused site.
		expect( net.calls.every( ( c ) => c.url.endsWith( '/token' ) || c.url.endsWith( '/webmasters/v3/sites' ) ) ).toBe( true );
		expect( JSON.stringify( net.calls.map( ( c ) => [ c.url, c.body ] ) ) ).not.toContain( 'other.com' );
		expect( logs.every( ( l ) => l.ok === false && /not a property/.test( l.error ?? '' ) ) ).toBe( true );
	} );

	it( 'is refused when the site is left out', async () => {
		const { net, names, call } = await setup( [], { allowWrites: 'true' } );
		for ( const name of names.filter( ( n ) => n !== 'sites' ) ) {
			const result = await call( name, { ...valid[ name ] } );
			expect( text( result ), name ).toMatch( /^Refused\. siteUrl: required/ );
		}
		expect( net.calls ).toHaveLength( 0 );
	} );

	it( 'is refused for a listed but unverified property', async () => {
		const { call } = await setup();
		expect( text( await call( 'site_info', { siteUrl: 'sc-domain:unverified.example' } ) ) ).toMatch( /not a property this service account can read/ );
	} );

	it( 'still answers for a site that is in the list', async () => {
		const { call } = await setup( [ [ 'googleapis.com', json( { siteUrl: SITE, permissionLevel: 'siteRestrictedUser' } ) ] ] );
		expect( data( await call( 'site_info', { siteUrl: SITE } ) ) ).toEqual( { siteUrl: SITE, permissionLevel: 'siteRestrictedUser' } );
	} );
} );

describe( 'writes', () => {
	it( 'refuses sitemaps_submit without confirm: true, before any Google call', async () => {
		const { net, logs, call } = await setup();
		for ( const confirm of [ undefined, false, 'true', 1 ] ) {
			const result = await call( 'sitemaps_submit', { siteUrl: SITE, feedpath: 'https://example.com/sitemap.xml', ...( confirm === undefined ? {} : { confirm } ) } );
			expect( result.isError ).toBe( true );
			expect( text( result ) ).toMatch( /was not run.*confirm: true/ );
		}
		expect( net.calls ).toHaveLength( 0 );
		expect( logs.every( ( l ) => l.error === 'not confirmed' && l.google === 0 ) ).toBe( true );
	} );

	it( 'runs sitemaps_submit once confirmed', async () => {
		const { net, call } = await setup( [ [ 'PUT /sitemaps/', new Response( null, { status: 204 } ) ] ] );
		const result = await call( 'sitemaps_submit', { siteUrl: SITE, feedpath: 'https://example.com/sitemap.xml', confirm: true } );
		expect( data( result ) ).toEqual( { siteUrl: SITE, submitted: 'https://example.com/sitemap.xml' } );
		expect( net.to( '/sitemaps/' ) ).toHaveLength( 1 );
	} );

	it.each( [ undefined, 'false', '', 'yes', '1' ] )( 'keeps sitemaps_delete off when ALLOW_WRITES is %j, even with confirm', async ( allowWrites ) => {
		const { net, logs, names, call } = await setup( [], { allowWrites } );
		expect( names ).not.toContain( 'sitemaps_delete' );
		const result = await call( 'sitemaps_delete', { siteUrl: SITE, feedpath: 'https://example.com/sitemap.xml', confirm: true } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toBe( 'sitemaps_delete is switched off in this deployment and was not run. Whoever runs the deployment can switch it on with ALLOW_WRITES=true.' );
		expect( net.calls ).toHaveLength( 0 );
		expect( logs[ 0 ] ).toMatchObject( { ok: false, google: 0, error: 'switched off' } );
	} );

	it.each( [ 'true', 'TRUE', true ] )( 'has sitemaps_delete when ALLOW_WRITES is %j, and it still needs confirm', async ( allowWrites ) => {
		const { net, names, call } = await setup( [ [ 'DELETE /sitemaps/', new Response( null, { status: 204 } ) ] ], { allowWrites } );
		expect( names ).toContain( 'sitemaps_delete' );
		const args = { siteUrl: SITE, feedpath: 'https://example.com/sitemap.xml' };
		expect( text( await call( 'sitemaps_delete', args ) ) ).toMatch( /was not run.*confirm: true/ );
		expect( net.calls ).toHaveLength( 0 );
		expect( data( await call( 'sitemaps_delete', { ...args, confirm: true } ) ) ).toEqual( { siteUrl: SITE, deleted: 'https://example.com/sitemap.xml' } );
		expect( net.to( '/sitemaps/' ).map( ( c ) => c.method ) ).toEqual( [ 'DELETE' ] );
	} );
} );

describe( 'compare_periods', () => {
	const current = { rows: [ { keys: [ 'wp cron' ], clicks: 10, impressions: 100, ctr: 0.1, position: 4 }, { keys: [ 'new query' ], clicks: 2, impressions: 20, ctr: 0.1, position: 9 } ] };
	const previous = { rows: [ { keys: [ 'wp cron' ], clicks: 6, impressions: 120, ctr: 0.05, position: 6 } ] };
	const routes = (): Parameters<typeof fakeFetch>[ 0 ] => [ [ 'searchAnalytics/query', ( call ) => json( ( call.body as { startDate: string } ).startDate === '2026-11-13' ? current : previous ) ] ];

	it( 'compares the last 28 settled days with the 28 before, by query, when nothing else is said', async () => {
		const { net, call } = await setup( routes() );
		const result = data( await call( 'compare_periods', { siteUrl: SITE } ) );
		expect( queries( net ).sort( ( a, b ) => String( b.startDate ).localeCompare( String( a.startDate ) ) ) ).toEqual( [
			{ startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query' ], type: 'web', rowLimit: 250 },
			{ startDate: '2026-10-16', endDate: '2026-11-12', dimensions: [ 'query' ], type: 'web', rowLimit: 250 },
		] );
		expect( result ).toMatchObject( { dimensions: [ 'query' ], current: { startDate: '2026-11-13', endDate: '2026-12-10' }, previous: { startDate: '2026-10-16', endDate: '2026-11-12' } } );
		expect( result.rows ).toEqual( [
			{ keys: [ 'wp cron' ], current: { clicks: 10, impressions: 100, ctr: 0.1, position: 4 }, previous: { clicks: 6, impressions: 120, ctr: 0.05, position: 6 }, change: { clicks: 4, impressions: -20, ctr: 0.05, position: -2 } },
			{ keys: [ 'new query' ], current: { clicks: 2, impressions: 20, ctr: 0.1, position: 9 }, previous: null, change: { clicks: 2, impressions: 20, ctr: null, position: null } },
		] );
	} );

	it( 'passes the dates, dimensions and filters it was given to both periods', async () => {
		const { net, call } = await setup( [ [ 'searchAnalytics/query', json( {} ) ] ] );
		const filter = [ { filters: [ { dimension: 'page', operator: 'contains', expression: '/guides/' } ] } ];
		const result = data( await call( 'compare_periods', {
			siteUrl: SITE, dimensions: [ 'query', 'device' ], startDate: '2026-12-01', endDate: '2026-12-07', compareStartDate: '2025-12-01', compareEndDate: '2025-12-07',
			type: 'image', dataState: 'all', aggregationType: 'byPage', rowLimit: 50, dimensionFilterGroups: filter,
		} ) );
		const same = { dimensions: [ 'query', 'device' ], type: 'image', dataState: 'all', aggregationType: 'byPage', rowLimit: 50, dimensionFilterGroups: [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'contains', expression: '/guides/' } ] } ] };
		expect( queries( net ).sort( ( a, b ) => String( b.startDate ).localeCompare( String( a.startDate ) ) ) ).toEqual( [
			{ startDate: '2026-12-01', endDate: '2026-12-07', ...same },
			{ startDate: '2025-12-01', endDate: '2025-12-07', ...same },
		] );
		expect( result.rows ).toEqual( [] );
	} );

	it.each( [
		[ { dimensions: [ 'date' ] }, /^Refused\. dimensions\[0\]: must be one of query, page, country, device, searchAppearance/ ],
		[ { dimensions: [] }, /dimensions: at least one/ ],
		[ { compareStartDate: '2026-01-01' }, /compareStartDate, compareEndDate: give both or neither/ ],
		[ { compareStartDate: '2026-02-01', compareEndDate: '2026-01-01' }, /compareStartDate: 2026-02-01 is after compareEndDate/ ],
		[ { startRow: 5 }, /startRow: not a field of compare_periods/ ],
	] )( 'refuses %j before anything reaches Google', async ( args, message ) => {
		const { net, call } = await setup();
		expect( text( await call( 'compare_periods', { siteUrl: SITE, ...args } ) ) ).toMatch( message );
		expect( net.calls ).toHaveLength( 0 );
	} );
} );

describe( 'page_history', () => {
	const PAGE = 'https://example.com/guides/past-due-actions';
	const filter = [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: PAGE } ] } ];
	const answers = ( call: { body: unknown } ): Response => {
		const dims = ( call.body as { dimensions?: string[] } ).dimensions;
		if ( ! dims ) {
			return json( { rows: [ { clicks: 5, impressions: 60, ctr: 0.0833, position: 6.2 } ] } );
		}
		return dims[ 0 ] === 'date'
			? json( { rows: [ { keys: [ '2026-12-10' ], clicks: 3, impressions: 40, ctr: 0.075, position: 6 }, { keys: [ '2026-12-08' ], clicks: 2, impressions: 20, ctr: 0.1, position: 6.5 } ] } )
			: json( { rows: [ { keys: [ 'past due actions' ], clicks: 4, impressions: 30, ctr: 0.133, position: 3 } ] } );
	};

	it( 'returns the page\'s days in order, its totals and its top queries, for the last 90 settled days', async () => {
		const { net, call } = await setup( [ [ 'searchAnalytics/query', answers ] ] );
		const result = data( await call( 'page_history', { siteUrl: SITE, page: PAGE } ) );
		expect( result ).toEqual( {
			page: PAGE, startDate: '2026-09-12', endDate: '2026-12-10',
			totals: { clicks: 5, impressions: 60, ctr: 0.0833, position: 6.2 },
			days: [ { date: '2026-12-08', clicks: 2, impressions: 20, ctr: 0.1, position: 6.5 }, { date: '2026-12-10', clicks: 3, impressions: 40, ctr: 0.075, position: 6 } ],
			queries: [ { query: 'past due actions', clicks: 4, impressions: 30, ctr: 0.133, position: 3 } ],
		} );
		const range = { startDate: '2026-09-12', endDate: '2026-12-10', type: 'web', dimensionFilterGroups: filter };
		const sent = queries( net ).sort( ( a, b ) => JSON.stringify( a.dimensions ?? '' ).localeCompare( JSON.stringify( b.dimensions ?? '' ) ) );
		expect( sent ).toEqual( [
			{ ...range, rowLimit: 1 },
			{ ...range, dimensions: [ 'date' ], rowLimit: 90 },
			{ ...range, dimensions: [ 'query' ], rowLimit: 10 },
		] );
	} );

	it( 'skips the queries call when queries is 0, and answers zeros for a page with no impressions', async () => {
		const { net, call } = await setup( [ [ 'searchAnalytics/query', json( {} ) ] ] );
		const result = data( await call( 'page_history', { siteUrl: SITE, page: PAGE, queries: 0, startDate: '2026-12-01', endDate: '2026-12-07', dataState: 'all' } ) );
		expect( result ).toEqual( { page: PAGE, startDate: '2026-12-01', endDate: '2026-12-07', totals: { clicks: 0, impressions: 0, ctr: 0, position: 0 }, days: [], queries: [] } );
		expect( queries( net ) ).toHaveLength( 2 );
		expect( queries( net ).every( ( q ) => q.dataState === 'all' ) ).toBe( true );
	} );

	it.each( [
		[ {}, /page: required/ ],
		[ { page: '/guides/past-due-actions' }, /page: must be a full URL/ ],
		[ { page: PAGE, queries: 5000 }, /queries: must be a whole number from 0 to 1000/ ],
		[ { page: PAGE, dimensions: [ 'query' ] }, /dimensions: not a field of page_history/ ],
	] )( 'refuses %j before anything reaches Google', async ( args, message ) => {
		const { net, call } = await setup();
		expect( text( await call( 'page_history', { siteUrl: SITE, ...args } ) ) ).toMatch( message );
		expect( net.calls ).toHaveLength( 0 );
	} );
} );

describe( 'top_movers', () => {
	const current = { rows: [ { keys: [ '/a' ], clicks: 50, impressions: 500, ctr: 0.1, position: 3 }, { keys: [ '/b' ], clicks: 1, impressions: 90, ctr: 0.011, position: 12 }, { keys: [ '/same' ], clicks: 4, impressions: 40, ctr: 0.1, position: 5 } ] };
	const previous = { rows: [ { keys: [ '/a' ], clicks: 10, impressions: 400, ctr: 0.025, position: 5 }, { keys: [ '/b' ], clicks: 9, impressions: 20, ctr: 0.45, position: 2 }, { keys: [ '/same' ], clicks: 4, impressions: 40, ctr: 0.1, position: 5 }, { keys: [ '/gone' ], clicks: 20, impressions: 300, ctr: 0.066, position: 4 } ] };
	const routes = (): Parameters<typeof fakeFetch>[ 0 ] => [ [ 'searchAnalytics/query', ( call ) => json( ( call.body as { endDate: string } ).endDate === '2026-12-10' ? current : previous ) ] ];

	it( 'ranks pages by the change in clicks, the last 7 settled days against the 7 before', async () => {
		const { net, call } = await setup( routes() );
		const result = data( await call( 'top_movers', { siteUrl: SITE } ) ) as { up: { keys: string[]; change: { clicks: number } }[]; down: { keys: string[]; change: { clicks: number } }[] };
		expect( result ).toMatchObject( { dimension: 'page', metric: 'clicks', current: { startDate: '2026-12-04', endDate: '2026-12-10' }, previous: { startDate: '2026-11-27', endDate: '2026-12-03' } } );
		expect( result.up.map( ( r ) => [ r.keys[ 0 ], r.change.clicks ] ) ).toEqual( [ [ '/a', 40 ] ] );
		expect( result.down.map( ( r ) => [ r.keys[ 0 ], r.change.clicks ] ) ).toEqual( [ [ '/gone', -20 ], [ '/b', -8 ] ] );
		expect( queries( net ).every( ( q ) => JSON.stringify( q.dimensions ) === '["page"]' && q.rowLimit === 1000 && q.type === 'web' ) ).toBe( true );
	} );

	it( 'takes the dimension, days, end date, metric and limit it was given', async () => {
		const { net, call } = await setup( routes() );
		const result = data( await call( 'top_movers', { siteUrl: SITE, dimension: 'query', days: 28, endDate: '2026-12-10', metric: 'impressions', limit: 1, rowLimit: 5000 } ) ) as { up: { keys: string[] }[]; down: { keys: string[] }[] };
		expect( result ).toMatchObject( { dimension: 'query', metric: 'impressions', current: { startDate: '2026-11-13', endDate: '2026-12-10' }, previous: { startDate: '2026-10-16', endDate: '2026-11-12' } } );
		expect( result.up.map( ( r ) => r.keys[ 0 ] ) ).toEqual( [ '/a' ] );
		expect( result.down.map( ( r ) => r.keys[ 0 ] ) ).toEqual( [ '/gone' ] );
		expect( queries( net ).every( ( q ) => JSON.stringify( q.dimensions ) === '["query"]' && q.rowLimit === 5000 ) ).toBe( true );
	} );

	it.each( [
		[ { dimension: 'country' }, /dimension: must be one of page, query/ ],
		[ { days: 0 }, /days: must be a whole number from 1 to 180/ ],
		[ { metric: 'position' }, /metric: must be one of clicks, impressions/ ],
		[ { limit: 500 }, /limit: must be a whole number from 1 to 100/ ],
		[ { startDate: '2026-12-01' }, /startDate: not a field of top_movers/ ],
	] )( 'refuses %j before anything reaches Google', async ( args, message ) => {
		const { net, call } = await setup();
		expect( text( await call( 'top_movers', { siteUrl: SITE, ...args } ) ) ).toMatch( message );
		expect( net.calls ).toHaveLength( 0 );
	} );
} );

describe( 'errors and the log', () => {
	it( 'returns Google\'s permission error as a clear tool error', async () => {
		const { logs, call } = await setup( [ [ '/sitemaps/', json( { error: { code: 403, message: 'User does not have sufficient permission for site.', status: 'PERMISSION_DENIED' } }, 403 ) ] ] );
		const result = await call( 'sitemaps_submit', { siteUrl: SITE, feedpath: 'https://example.com/sitemap.xml', confirm: true } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toBe( 'sitemaps.submit: Google answered 403 PERMISSION_DENIED: User does not have sufficient permission for site. The service account does not have this permission on the property (a Restricted user can only read).' );
		expect( logs[ 0 ] ).toMatchObject( { ok: false, google: 403 } );
	} );

	it( 'returns a quota error as a clear tool error', async () => {
		const { call } = await setup( [ [ 'index:inspect', json( { error: { code: 429, message: 'Quota exceeded for sc-domain:example.com.', status: 'RESOURCE_EXHAUSTED' } }, 429 ) ] ] );
		const result = await call( 'inspect_url', { siteUrl: SITE, inspectionUrl: 'https://example.com/a' } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toMatch( /Google answered 429 RESOURCE_EXHAUSTED: Quota exceeded.*wait before trying again/ );
	} );

	it( 'returns a failure of one period of a comparison as a tool error, not a crash', async () => {
		const { call } = await setup( [ [ 'searchAnalytics/query', ( c ) => ( ( c.body as { endDate: string } ).endDate === '2026-12-10' ? json( { rows: [] } ) : json( { error: { code: 500, message: 'Backend error', status: 'INTERNAL' } }, 500 ) ) ] ] );
		const result = await call( 'top_movers', { siteUrl: SITE } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toMatch( /searchanalytics\.query: Google answered 500 INTERNAL: Backend error/ );
	} );

	it( 'never puts a token or key in the log', async () => {
		const { logs, call } = await setup( [ [ 'googleapis.com', json( {} ) ] ] );
		await call( 'site_info', { siteUrl: SITE } );
		await call( 'sites', {} );
		expect( JSON.stringify( logs ) ).not.toMatch( /google-token|PRIVATE KEY/ );
	} );

	it( 'answers an unknown tool with the list', async () => {
		const { call } = await setup();
		expect( text( await call( 'request_indexing', {} ) ) ).toMatch( /Unknown tool "request_indexing"\. Tools: sites, search_analytics/ );
	} );
} );

describe( 'modules', () => {
	it( 'loads search-console when MODULES is empty or names it', async () => {
		const key = await serviceAccountKey();
		for ( const modules of [ undefined, '', 'search-console', ' search-console , search-console ' ] ) {
			expect( loadModules( { serviceAccountKey: key, modules } ).map( ( m ) => m.name ) ).toEqual( [ 'search-console' ] );
		}
	} );

	it( 'says which module this version does not have', async () => {
		const key = await serviceAccountKey();
		expect( () => loadModules( { serviceAccountKey: key, modules: 'search-console,ga4' } ) ).toThrow( 'MODULES: "ga4" is not a module of this version. It has: search-console.' );
	} );

	it( 'says when there is no key, or a bad one', () => {
		expect( () => loadModules( { serviceAccountKey: '' } ) ).toThrow( /GOOGLE_SERVICE_ACCOUNT_KEY is not set/ );
		expect( () => loadModules( { serviceAccountKey: 'not json' } ) ).toThrow( /GOOGLE_SERVICE_ACCOUNT_KEY is not JSON/ );
	} );
} );
