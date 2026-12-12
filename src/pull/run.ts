// The daily pull (search-console-mcp#1): numbers from Google into
// `search-console/<property>/daily/<date>/` in the data repo, as one
// self-merging pull request. Two modes:
//   daily    - the day two days back (Search Console's lag), the day before
//              it again in case its numbers settled late, the sitemap list,
//              and a rotating sample of URL inspections.
//   backfill - days Google has numbers for and the repo has no folder for,
//              newest first, a few per run, until none are left.
// Everything it needs is passed in, so the tests run it against recorded
// answers.

import type { Google, SearchAnalyticsRow } from '../google';
import { GoogleError } from '../google';
import type { DataRepo } from './github';
import { BREAKDOWNS, analyticsCsv, inspectionsCsv, sitemapUrlsCsv, sitemapsJson, totalsCsv, type Inspection, type SitemapUrl } from './files';
import { addDays, dataDate, historyStart, isoDate, missing, propertyFolder, sample } from './plan';

export interface PullConfig {
	rowLimit: number;
	inspectPerDay: number;
	backfillDays: number;
}

export interface PullDeps {
	mode: 'daily' | 'backfill';
	now: number;
	google: Google;
	repo: DataRepo;
	config: PullConfig;
	// Reads the site's sitemap files; injected so tests need no network.
	sitemaps: ( paths: string[] ) => Promise<{ urls: SitemapUrl[]; failed: string[] }>;
}

export interface PullResult {
	mode: 'daily' | 'backfill';
	property: string;
	dates: string[];
	files: number;
	inspected: number;
	notes: string[];
	pr?: { number: number; url: string; merged: string };
	// Backfill only: true when no day is left to fetch.
	complete?: boolean;
}

const query = ( date: string, dimensions: readonly string[], rowLimit: number ) => ( {
	startDate: date, endDate: date, dimensions: [ ...dimensions ], type: 'web', dataState: 'final', rowLimit,
} );

async function dayFiles( google: Google, dir: string, date: string, totals: Map<string, SearchAnalyticsRow>, rowLimit: number ): Promise<{ files: Record<string, string>; pages: string[] }> {
	const files: Record<string, string> = {};
	let pages: string[] = [];
	for ( const b of BREAKDOWNS ) {
		const res = await google.searchAnalytics( query( date, b.dimensions, rowLimit ) );
		files[ `${ dir }/${ date }/${ b.file }` ] = analyticsCsv( b.dimensions, res.rows );
		if ( b.file === 'pages.csv' ) {
			pages = ( res.rows ?? [] ).map( ( r ) => r.keys?.[ 0 ] ?? '' ).filter( Boolean );
		}
	}
	files[ `${ dir }/${ date }/totals.csv` ] = totalsCsv( date, totals.get( date ) );
	return { files, pages };
}

export async function runPull( { mode, now, google, repo, config, sitemaps }: PullDeps ): Promise<PullResult> {
	const property = propertyFolder( google.siteUrl );
	const dir = `search-console/${ property }/daily`;
	const newest = dataDate( now );
	const result: PullResult = { mode, property, dates: [], files: 0, inspected: 0, notes: [] };

	// One request gives the property's totals for every day in range, and
	// with them the list of days Google has numbers for.
	const from = mode === 'daily' ? addDays( newest, -1 ) : historyStart( newest );
	const byDate = await google.searchAnalytics( { startDate: from, endDate: newest, dimensions: [ 'date' ], type: 'web', dataState: 'final', rowLimit: 1000 } );
	const totals = new Map( ( byDate.rows ?? [] ).map( ( r ) => [ r.keys?.[ 0 ] ?? '', r ] as const ) );

	const state = await repo.state( dir );
	const dates = mode === 'daily' ? [ newest, addDays( newest, -1 ) ] : missing( [ ...totals.keys() ], state.entries, config.backfillDays );
	if ( dates.length === 0 ) {
		return { ...result, complete: true };
	}

	const files: Record<string, string> = {};
	let pages: string[] = [];
	for ( const date of dates ) {
		const day = await dayFiles( google, dir, date, totals, config.rowLimit );
		Object.assign( files, day.files );
		if ( date === newest ) {
			pages = day.pages;
		}
	}

	if ( mode === 'daily' ) {
		const list = await google.sitemapsList();
		files[ `${ dir }/${ newest }/sitemaps.json` ] = sitemapsJson( list.sitemap );
		const read = await sitemaps( ( list.sitemap ?? [] ).map( ( s ) => s.path ) );
		files[ `${ dir }/${ newest }/sitemap-urls.csv` ] = sitemapUrlsCsv( read.urls );
		for ( const f of read.failed ) {
			result.notes.push( `sitemap not read: ${ f }` );
		}
		// No sitemap to go by: inspect the pages that had impressions.
		const candidates = read.urls.length ? read.urls.map( ( u ) => u.loc ) : pages;
		const inspections: Inspection[] = [];
		for ( const url of sample( candidates, isoDate( now ), config.inspectPerDay ) ) {
			try {
				inspections.push( { url, inspectedAt: new Date( now ).toISOString(), result: await google.inspectUrl( url ) } );
			} catch ( e ) {
				inspections.push( { url, inspectedAt: new Date( now ).toISOString(), error: ( e as Error ).message } );
				// Out of quota: the rest would fail the same way.
				if ( e instanceof GoogleError && e.status === 429 ) {
					result.notes.push( 'URL inspection quota reached; stopped inspecting for today' );
					break;
				}
			}
		}
		result.inspected = inspections.filter( ( i ) => ! i.error ).length;
		files[ `${ dir }/${ newest }/inspections.csv` ] = inspectionsCsv( inspections );
	}

	result.dates = dates;
	result.files = Object.keys( files ).length;
	const span = dates.length === 1 ? dates[ 0 ]! : `${ dates[ dates.length - 1 ] } to ${ dates[ 0 ] }`;
	const title = mode === 'daily' ? `Search Console ${ property }: ${ newest }` : `Search Console ${ property }: backfill ${ span }`;
	const sha = await repo.commit( state, files, `${ title }\n\nPulled by search-console-mcp from the Search Console API for ${ google.siteUrl }.` );
	if ( ! sha ) {
		result.notes.push( 'nothing changed: the repo already has these numbers' );
		return result;
	}
	const stamp = new Date( now ).toISOString().slice( 0, 16 ).replace( /[-:T]/g, '' );
	const pr = await repo.publish( {
		branch: `search-console/${ property }/${ mode }-${ stamp }`,
		sha,
		title,
		body: [
			`Search Console numbers for \`${ google.siteUrl }\`, pulled by the search-console-mcp Worker.`,
			'',
			`- Days: ${ dates.join( ', ' ) }`,
			`- Files: ${ result.files } under \`${ dir }/\``,
			...( mode === 'daily' ? [ `- URL inspections: ${ result.inspected }` ] : [] ),
			...result.notes.map( ( n ) => `- Note: ${ n }` ),
		].join( '\n' ),
	} );
	result.pr = { number: pr.number, url: pr.url, merged: pr.merged };
	if ( pr.note ) {
		result.notes.push( pr.note );
	}
	return result;
}
