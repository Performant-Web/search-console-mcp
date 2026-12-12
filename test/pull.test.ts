import { beforeEach, describe, expect, it } from 'vitest';
import { forgetToken, google } from '../src/google';
import type { DataRepo, RepoState } from '../src/pull/github';
import { runPull, type PullDeps } from '../src/pull/run';
import { fakeFetch, googleToken, json, serviceAccountKey, type Call } from './helpers';

const NOW = Date.parse( '2026-12-12T11:07:00Z' );
const DIR = 'search-console/example.com/daily';

beforeEach( forgetToken );

// Google, as recorded: totals by date, then the breakdowns of one day.
function analytics( call: Call ): Response {
	const body = call.body as { startDate: string; dimensions: string[] };
	const day = body.startDate;
	const key = body.dimensions.join( '+' );
	if ( key === 'date' ) {
		return json( { rows: [
			{ keys: [ '2026-12-07' ], clicks: 1, impressions: 30, ctr: 0.0333, position: 14 },
			{ keys: [ '2026-12-08' ], clicks: 0, impressions: 12, ctr: 0, position: 22.5 },
			{ keys: [ '2026-12-09' ], clicks: 2, impressions: 41, ctr: 0.0488, position: 11.2 },
			{ keys: [ '2026-12-10' ], clicks: 3, impressions: 50, ctr: 0.06, position: 9.8 },
		] } );
	}
	const rows: Record<string, unknown[]> = {
		page: [ { keys: [ 'https://example.com/' ], clicks: 1, impressions: 20, ctr: 0.05, position: 8 }, { keys: [ 'https://example.com/guides/a' ], clicks: 2, impressions: 30, ctr: 0.0667, position: 11 } ],
		query: [ { keys: [ `query for ${ day }` ], clicks: 2, impressions: 25, ctr: 0.08, position: 9 } ],
		'page+query': [ { keys: [ 'https://example.com/guides/a', `query for ${ day }` ], clicks: 2, impressions: 25, ctr: 0.08, position: 9 } ],
		device: [ { keys: [ 'MOBILE' ], clicks: 3, impressions: 50, ctr: 0.06, position: 9.8 } ],
		country: [ { keys: [ 'can' ], clicks: 3, impressions: 50, ctr: 0.06, position: 9.8 } ],
	};
	return json( { rows: rows[ key ] } );
}

const inspection = ( call: Call ): Response => json( { inspectionResult: { indexStatusResult: {
	verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T03:10:00Z', googleCanonical: ( call.body as { inspectionUrl: string } ).inspectionUrl,
} } } );

interface Repo extends DataRepo {
	files: Record<string, string>;
	published: Parameters<DataRepo[ 'publish' ]>[ 0 ][];
}

function fakeRepo( entries: string[] = [], changed = true ): Repo {
	const repo: Repo = {
		files: {},
		published: [],
		state: async () => ( { head: 'head1', tree: 'tree1', entries } ),
		commit: async ( _state: RepoState, files ) => {
			repo.files = files;
			return changed ? 'commit2' : null;
		},
		publish: async ( input ) => {
			repo.published.push( input );
			return { number: 7, url: 'https://github.com/acme/data/pull/7', merged: 'merged' };
		},
	};
	return repo;
}

async function deps( mode: 'daily' | 'backfill', repo: Repo, routes: Parameters<typeof fakeFetch>[ 0 ] = [], over: Partial<PullDeps> = {} ): Promise<{ net: ReturnType<typeof fakeFetch>; deps: PullDeps }> {
	const net = fakeFetch( [
		[ 'oauth2.googleapis.com/token', googleToken() ],
		...routes,
		[ 'searchAnalytics/query', analytics ],
		[ 'index:inspect', inspection ],
		[ 'GET /sitemaps', json( { sitemap: [ { path: 'https://example.com/sitemap.xml', lastSubmitted: '2026-12-01T00:00:00Z', isSitemapsIndex: false } ] } ) ],
	] );
	return { net, deps: {
		mode, now: NOW, repo,
		google: google( { saKey: await serviceAccountKey(), siteUrl: 'sc-domain:example.com', fetcher: net.fetch } ),
		config: { rowLimit: 1000, inspectPerDay: 20, backfillDays: 2 },
		sitemaps: async ( paths ) => ( { urls: [ { loc: 'https://example.com/', sitemap: paths[ 0 ]! }, { loc: 'https://example.com/guides/a', lastmod: '2026-12-01', sitemap: paths[ 0 ]! }, { loc: 'https://example.com/new', sitemap: paths[ 0 ]! } ], failed: [] } ),
		...over,
	} };
}

describe( 'the daily pull', () => {
	it( 'writes the day two days back, the day before it again, the sitemaps and the inspections', async () => {
		const repo = fakeRepo();
		const { net, deps: d } = await deps( 'daily', repo );
		const result = await runPull( d );

		expect( Object.keys( repo.files ).sort() ).toEqual( [
			...[ 'countries.csv', 'devices.csv', 'page-query.csv', 'pages.csv', 'queries.csv', 'totals.csv' ].map( ( f ) => `${ DIR }/2026-12-09/${ f }` ),
			...[ 'countries.csv', 'devices.csv', 'inspections.csv', 'page-query.csv', 'pages.csv', 'queries.csv', 'sitemap-urls.csv', 'sitemaps.json', 'totals.csv' ].map( ( f ) => `${ DIR }/2026-12-10/${ f }` ),
		] );
		expect( repo.files[ `${ DIR }/2026-12-10/pages.csv` ] ).toBe( 'page,clicks,impressions,ctr,position\nhttps://example.com/guides/a,2,30,0.0667,11\nhttps://example.com/,1,20,0.05,8\n' );
		expect( repo.files[ `${ DIR }/2026-12-10/totals.csv` ] ).toBe( 'date,clicks,impressions,ctr,position\n2026-12-10,3,50,0.06,9.8\n' );
		expect( repo.files[ `${ DIR }/2026-12-09/queries.csv` ] ).toContain( 'query for 2026-12-09,2,25,0.08,9' );
		expect( repo.files[ `${ DIR }/2026-12-10/sitemap-urls.csv` ] ).toBe( 'url,lastmod,sitemap\nhttps://example.com/,,https://example.com/sitemap.xml\nhttps://example.com/guides/a,2026-12-01,https://example.com/sitemap.xml\nhttps://example.com/new,,https://example.com/sitemap.xml\n' );
		expect( JSON.parse( repo.files[ `${ DIR }/2026-12-10/sitemaps.json` ]! ) ).toEqual( { sitemap: [ { path: 'https://example.com/sitemap.xml', lastSubmitted: '2026-12-01T00:00:00Z', isSitemapsIndex: false } ] } );
		expect( repo.files[ `${ DIR }/2026-12-10/inspections.csv` ]!.split( '\n' ).slice( 1, 4 ).map( ( l ) => l.split( ',' ).slice( 0, 4 ).join( ',' ) ) ).toEqual( [
			'https://example.com/,2026-12-12T11:07:00.000Z,PASS,Submitted and indexed',
			'https://example.com/guides/a,2026-12-12T11:07:00.000Z,PASS,Submitted and indexed',
			'https://example.com/new,2026-12-12T11:07:00.000Z,PASS,Submitted and indexed',
		] );

		// Every breakdown asks for one settled day of web results.
		const asked = net.to( 'searchAnalytics' ).map( ( c ) => c.body as Record<string, unknown> );
		expect( asked[ 0 ] ).toEqual( { startDate: '2026-12-09', endDate: '2026-12-10', dimensions: [ 'date' ], type: 'web', dataState: 'final', rowLimit: 1000 } );
		expect( asked[ 1 ] ).toEqual( { startDate: '2026-12-10', endDate: '2026-12-10', dimensions: [ 'page' ], type: 'web', dataState: 'final', rowLimit: 1000 } );
		expect( asked ).toHaveLength( 11 );

		expect( repo.published ).toHaveLength( 1 );
		expect( repo.published[ 0 ] ).toMatchObject( { branch: 'search-console/example.com/daily-202612121107', sha: 'commit2', title: 'Search Console example.com: 2026-12-10' } );
		expect( repo.published[ 0 ]!.body ).toContain( 'URL inspections: 3' );
		expect( result ).toMatchObject( { mode: 'daily', property: 'example.com', dates: [ '2026-12-10', '2026-12-09' ], files: 15, inspected: 3, pr: { number: 7, merged: 'merged' } } );
	} );

	it( 'stays inside the Free plan\'s 50 requests with 20 inspections', async () => {
		const repo = fakeRepo();
		const urls = Array.from( { length: 60 }, ( _, i ) => ( { loc: `https://example.com/p${ i }`, sitemap: 'https://example.com/sitemap.xml' } ) );
		const { net, deps: d } = await deps( 'daily', repo, [], { sitemaps: async () => ( { urls, failed: [] } ) } );
		const result = await runPull( d );
		expect( result.inspected ).toBe( 20 );
		// Google's requests, plus 1 for the sitemap file and 9 for GitHub
		// (installation, token, state, tree, commit, branch, PR, merge, delete).
		expect( net.calls.length + 1 + 9 ).toBeLessThanOrEqual( 50 );
	} );

	it( 'writes a day with no numbers as empty files and a row of zeros', async () => {
		const repo = fakeRepo();
		const { deps: d } = await deps( 'daily', repo, [ [ 'searchAnalytics/query', json( {} ) ] ] );
		await runPull( d );
		expect( repo.files[ `${ DIR }/2026-12-10/pages.csv` ] ).toBe( 'page,clicks,impressions,ctr,position\n' );
		expect( repo.files[ `${ DIR }/2026-12-10/totals.csv` ] ).toBe( 'date,clicks,impressions,ctr,position\n2026-12-10,0,0,,\n' );
	} );

	it( 'inspects the pages with impressions when there is no sitemap', async () => {
		const repo = fakeRepo();
		const { net, deps: d } = await deps( 'daily', repo, [ [ 'GET /sitemaps', json( {} ) ] ], { sitemaps: async () => ( { urls: [], failed: [] } ) } );
		await runPull( d );
		expect( net.to( 'index:inspect' ).map( ( c ) => ( c.body as { inspectionUrl: string } ).inspectionUrl ) ).toEqual( [ 'https://example.com/', 'https://example.com/guides/a' ] );
	} );

	it( 'stops inspecting at the quota and still writes the day', async () => {
		const repo = fakeRepo();
		let n = 0;
		const { net, deps: d } = await deps( 'daily', repo, [ [ 'index:inspect', ( call ) => ++n === 2 ? json( { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, 429 ) : inspection( call ) ] ] );
		const result = await runPull( d );
		expect( net.to( 'index:inspect' ) ).toHaveLength( 2 );
		expect( result.inspected ).toBe( 1 );
		expect( result.notes ).toContain( 'URL inspection quota reached; stopped inspecting for today' );
		expect( repo.files[ `${ DIR }/2026-12-10/inspections.csv` ] ).toMatch( /https:\/\/example\.com\/guides\/a,.*429 RESOURCE_EXHAUSTED/ );
		expect( repo.published ).toHaveLength( 1 );
	} );

	it( 'notes a sitemap it could not read', async () => {
		const repo = fakeRepo();
		const { deps: d } = await deps( 'daily', repo, [], { sitemaps: async () => ( { urls: [], failed: [ 'https://example.com/sitemap.xml (503)' ] } ) } );
		const result = await runPull( d );
		expect( result.notes ).toContain( 'sitemap not read: https://example.com/sitemap.xml (503)' );
		expect( repo.published[ 0 ]!.body ).toContain( 'Note: sitemap not read' );
	} );

	it( 'opens no pull request when nothing changed', async () => {
		const repo = fakeRepo( [], false );
		const { deps: d } = await deps( 'daily', repo );
		const result = await runPull( d );
		expect( repo.published ).toHaveLength( 0 );
		expect( result.pr ).toBeUndefined();
		expect( result.notes ).toContain( 'nothing changed: the repo already has these numbers' );
	} );

	it( 'fails when Google refuses, without touching the repo', async () => {
		const repo = fakeRepo();
		const { deps: d } = await deps( 'daily', repo, [ [ 'searchAnalytics/query', json( { error: { code: 403, message: 'User does not have sufficient permission', status: 'PERMISSION_DENIED' } }, 403 ) ] ] );
		await expect( runPull( d ) ).rejects.toThrow( /403 PERMISSION_DENIED/ );
		expect( repo.published ).toHaveLength( 0 );
	} );
} );

describe( 'the backfill', () => {
	it( 'fetches the newest days Google has and the repo lacks, a few per run', async () => {
		const repo = fakeRepo( [ '2026-12-10', '2026-12-09' ] );
		const { net, deps: d } = await deps( 'backfill', repo );
		const result = await runPull( d );
		expect( result.dates ).toEqual( [ '2026-12-08', '2026-12-07' ] );
		expect( Object.keys( repo.files ) ).toHaveLength( 12 );
		expect( Object.keys( repo.files ).some( ( f ) => /inspections|sitemap/.test( f ) ) ).toBe( false );
		expect( repo.files[ `${ DIR }/2026-12-08/totals.csv` ] ).toBe( 'date,clicks,impressions,ctr,position\n2026-12-08,0,12,0,22.5\n' );
		// The first question covers Google's 16 months.
		expect( net.to( 'searchAnalytics' )[ 0 ]!.body ).toMatchObject( { startDate: '2025-08-01', endDate: '2026-12-10', dimensions: [ 'date' ] } );
		expect( net.to( 'index:inspect' ) ).toHaveLength( 0 );
		expect( repo.published[ 0 ] ).toMatchObject( { branch: 'search-console/example.com/backfill-202612121107', title: 'Search Console example.com: backfill 2026-12-07 to 2026-12-08' } );
		expect( result.complete ).toBeUndefined();
	} );

	it( 'reports complete, and writes nothing, when no day is missing', async () => {
		const repo = fakeRepo( [ '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10' ] );
		const { net, deps: d } = await deps( 'backfill', repo );
		const result = await runPull( d );
		expect( result ).toMatchObject( { complete: true, dates: [], files: 0 } );
		expect( net.to( 'searchAnalytics' ) ).toHaveLength( 1 );
		expect( repo.published ).toHaveLength( 0 );
	} );
} );
