import { beforeEach, describe, expect, it } from 'vitest';
import { forgetToken, google } from '../src/google';
import { callTool, type CallLog } from '../src/mcp/handler';
import { InvalidInput, TOOLS, searchAnalyticsBody } from '../src/mcp/tools';
import { fakeFetch, googleToken, json, serviceAccountKey, type FakeFetch } from './helpers';

const NOW = Date.parse( '2026-12-12T11:07:00Z' );

beforeEach( forgetToken );

async function setup( routes: Parameters<typeof fakeFetch>[ 0 ] = [] ): Promise<{ net: FakeFetch; logs: CallLog[]; call: ( name: string, args: Record<string, unknown> ) => ReturnType<typeof callTool> }> {
	const net = fakeFetch( [ [ 'oauth2.googleapis.com/token', googleToken() ], ...routes ] );
	const api = google( { saKey: await serviceAccountKey(), siteUrl: 'sc-domain:example.com', fetcher: net.fetch } );
	const logs: CallLog[] = [];
	return { net, logs, call: ( name, args ) => callTool( name, args, { google: api, login: 'octocat', log: ( l ) => logs.push( l ), now: () => NOW } ) };
}

const text = ( result: Awaited<ReturnType<typeof callTool>> ): string => ( result.content[ 0 ] as { text: string } ).text;

describe( 'search_analytics request body', () => {
	it( 'passes every field through unchanged', () => {
		const body = {
			startDate: '2026-11-01', endDate: '2026-11-28', dimensions: [ 'query', 'device' ], type: 'web',
			dimensionFilterGroups: [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: 'https://example.com/guides/past-due-actions' } ] } ],
			aggregationType: 'byPage', rowLimit: 250, startRow: 500, dataState: 'all',
		};
		expect( searchAnalyticsBody( structuredClone( body ), NOW ) ).toEqual( body );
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
		[ { searchType: 'web' }, /^searchType: not a field of search_analytics\. Fields: startDate, endDate/ ],
		[ { dimensionFilterGroups: [ { filters: [ { dimension: 'page', operator: 'like', expression: 'x' } ] } ] }, /^dimensionFilterGroups\[0\]\.filters\[0\]\.operator: must be one of contains/ ],
		[ { dimensionFilterGroups: [ { filters: [ { dimension: 'page' } ] } ] }, /^dimensionFilterGroups\[0\]\.filters\[0\]\.expression: required/ ],
		[ { dimensionFilterGroups: [ { filters: [] } ] }, /^dimensionFilterGroups\[0\]\.filters: must be a non-empty array/ ],
	] )( 'rejects %j naming Google\'s field', ( args, message ) => {
		expect( () => searchAnalyticsBody( args, NOW ) ).toThrow( InvalidInput );
		expect( () => searchAnalyticsBody( args, NOW ) ).toThrow( message );
	} );

	it.each( [ 'siteUrl', 'site', 'site_url', 'property' ] )( 'refuses a %s parameter', ( key ) => {
		expect( () => searchAnalyticsBody( { [ key ]: 'sc-domain:other.com' }, NOW ) ).toThrow( /the property cannot be passed/ );
	} );
} );

describe( 'tool calls', () => {
	it( 'has the seven tools, each with a closed schema', () => {
		expect( TOOLS.map( ( t ) => t.name ) ).toEqual( [ 'search_analytics', 'inspect_url', 'sitemaps_list', 'sitemaps_get', 'sitemaps_submit', 'sitemaps_delete', 'site_info' ] );
		for ( const tool of TOOLS ) {
			expect( tool.inputSchema.additionalProperties ).toBe( false );
			expect( JSON.stringify( tool.inputSchema ) ).not.toMatch( /siteUrl/ );
		}
	} );

	it( 'sends search_analytics to Google and returns its answer as it came', async () => {
		const answer = { rows: [ { keys: [ 'wp cron not running', 'MOBILE' ], clicks: 3, impressions: 90, ctr: 0.0333, position: 8.1 } ], responseAggregationType: 'byPage' };
		const { net, logs, call } = await setup( [ [ 'searchAnalytics/query', json( answer ) ] ] );
		const args = { startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query', 'device' ], dimensionFilterGroups: [ { filters: [ { dimension: 'page', expression: 'https://example.com/guides/past-due-actions' } ] } ] };
		const result = await call( 'search_analytics', args );
		expect( result.isError ).toBeUndefined();
		expect( JSON.parse( text( result ) ) ).toEqual( answer );
		expect( net.to( 'searchAnalytics' )[ 0 ]!.body ).toEqual( {
			startDate: '2026-11-13', endDate: '2026-12-10', dimensions: [ 'query', 'device' ], type: 'web', rowLimit: 1000,
			dimensionFilterGroups: [ { groupType: 'and', filters: [ { dimension: 'page', operator: 'equals', expression: 'https://example.com/guides/past-due-actions' } ] } ],
		} );
		expect( logs ).toEqual( [ { event: 'tool', tool: 'search_analytics', params: args, login: 'octocat', at: '2026-12-12T11:07:00.000Z', ms: 0, google: 200, ok: true } ] );
	} );

	it( 'pages with startRow', async () => {
		const { net, call } = await setup( [ [ 'searchAnalytics/query', json( { rows: [] } ) ] ] );
		await call( 'search_analytics', { dimensions: [ 'query' ], rowLimit: 25000, startRow: 25000 } );
		expect( net.to( 'searchAnalytics' )[ 0 ]!.body ).toMatchObject( { rowLimit: 25000, startRow: 25000 } );
	} );

	it( 'rejects an invalid request before anything reaches Google', async () => {
		const { net, logs, call } = await setup();
		const result = await call( 'search_analytics', { dimensions: [ 'keyword' ] } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toMatch( /nothing was sent to Google\. dimensions\[0\]: must be one of/ );
		expect( net.calls ).toHaveLength( 0 );
		expect( logs[ 0 ] ).toMatchObject( { ok: false, google: 0 } );
	} );

	it( 'cannot be pointed at another property', async () => {
		const { net, call } = await setup();
		for ( const tool of TOOLS ) {
			const result = await call( tool.name, { siteUrl: 'sc-domain:other.com', confirm: true } );
			expect( result.isError, tool.name ).toBe( true );
			expect( text( result ), tool.name ).toMatch( /the property cannot be passed/ );
		}
		expect( net.calls ).toHaveLength( 0 );
	} );

	it.each( [ 'sitemaps_submit', 'sitemaps_delete' ] )( 'refuses %s without confirm: true, before any Google call', async ( name ) => {
		const { net, logs, call } = await setup();
		for ( const confirm of [ undefined, false, 'true', 1 ] ) {
			const result = await call( name, { feedpath: 'https://example.com/sitemap.xml', ...( confirm === undefined ? {} : { confirm } ) } );
			expect( result.isError ).toBe( true );
			expect( text( result ) ).toMatch( /was not run.*confirm: true/ );
		}
		expect( net.calls ).toHaveLength( 0 );
		expect( logs.every( ( l ) => l.error === 'not confirmed' && l.google === 0 ) ).toBe( true );
	} );

	it( 'runs a write once confirmed', async () => {
		const { net, call } = await setup( [ [ 'PUT /sitemaps/', new Response( null, { status: 204 } ) ] ] );
		const result = await call( 'sitemaps_submit', { feedpath: 'https://example.com/sitemap.xml', confirm: true } );
		expect( JSON.parse( text( result ) ) ).toEqual( { submitted: 'https://example.com/sitemap.xml' } );
		expect( net.to( '/sitemaps/' ) ).toHaveLength( 1 );
	} );

	it( 'returns Google\'s permission error as a clear tool error', async () => {
		const { logs, call } = await setup( [ [ '/sitemaps/', json( { error: { code: 403, message: 'User does not have sufficient permission for site.', status: 'PERMISSION_DENIED' } }, 403 ) ] ] );
		const result = await call( 'sitemaps_submit', { feedpath: 'https://example.com/sitemap.xml', confirm: true } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toBe( 'sitemaps.submit: Google answered 403 PERMISSION_DENIED: User does not have sufficient permission for site. The deployment\'s service account does not have this permission on the property (a Restricted user can only read).' );
		expect( logs[ 0 ] ).toMatchObject( { ok: false, google: 403 } );
	} );

	it( 'returns a quota error as a clear tool error', async () => {
		const { call } = await setup( [ [ 'index:inspect', json( { error: { code: 429, message: 'Quota exceeded for sc-domain:example.com.', status: 'RESOURCE_EXHAUSTED' } }, 429 ) ] ] );
		const result = await call( 'inspect_url', { inspectionUrl: 'https://example.com/a' } );
		expect( result.isError ).toBe( true );
		expect( text( result ) ).toMatch( /Google answered 429 RESOURCE_EXHAUSTED: Quota exceeded.*wait before trying again/ );
	} );

	it( 'never puts a token or key in the log', async () => {
		const { logs, call } = await setup( [ [ 'googleapis.com', json( {} ) ] ] );
		await call( 'site_info', {} );
		expect( JSON.stringify( logs ) ).not.toMatch( /google-token|PRIVATE KEY/ );
	} );

	it( 'answers an unknown tool with the list', async () => {
		const { call } = await setup();
		expect( text( await call( 'request_indexing', {} ) ) ).toMatch( /Unknown tool "request_indexing"\. Tools: search_analytics/ );
	} );
} );
