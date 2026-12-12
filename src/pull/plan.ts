// Which days to pull and which pages to inspect. Pure: dates are
// YYYY-MM-DD strings, and "now" is always passed in.

const DAY = 86_400_000;

export const isoDate = ( ms: number ): string => new Date( ms ).toISOString().slice( 0, 10 );

export function addDays( date: string, days: number ): string {
	return isoDate( Date.parse( `${ date }T00:00:00Z` ) + days * DAY );
}

// Search Console's numbers for a day settle about two days later, so the
// newest day worth pulling is two days before the run.
export function dataDate( now: number, lagDays = 2 ): string {
	return isoDate( now - lagDays * DAY );
}

// Google keeps 16 months. Month arithmetic clamps to the 1st so a short
// month never skips forward.
export function historyStart( date: string, months = 16 ): string {
	const d = new Date( `${ date }T00:00:00Z` );
	const start = new Date( Date.UTC( d.getUTCFullYear(), d.getUTCMonth() - months, 1 ) );
	return isoDate( start.getTime() );
}

// Days Google has numbers for that the data repo has no folder for, newest
// first, at most `limit`.
export function missing( withData: string[], existing: string[], limit: number ): string[] {
	const have = new Set( existing );
	return [ ...new Set( withData ) ].filter( ( d ) => /^\d{4}-\d{2}-\d{2}$/.test( d ) && ! have.has( d ) ).sort().reverse().slice( 0, Math.max( 0, limit ) );
}

// A rotating window over the sorted URL list: with 50 URLs and 20 a day,
// every URL is inspected at least every third day. No state to keep: the
// window starts where the day number says.
export function sample( urls: string[], date: string, perDay: number ): string[] {
	const list = [ ...new Set( urls ) ].sort();
	if ( perDay <= 0 || list.length === 0 ) {
		return [];
	}
	if ( list.length <= perDay ) {
		return list;
	}
	const day = Math.floor( Date.parse( `${ date }T00:00:00Z` ) / DAY );
	const start = ( day * perDay ) % list.length;
	const out: string[] = [];
	for ( let i = 0; i < perDay; i++ ) {
		out.push( list[ ( start + i ) % list.length ]! );
	}
	return out;
}

// The folder a property's files live in: `sc-domain:example.com` and
// `https://example.com/` are both `example.com`; a URL-prefix property with
// a path keeps it (`example.com_blog`). Only [a-z0-9._-] survives.
export function propertyFolder( siteUrl: string ): string {
	const bare = siteUrl.replace( /^sc-domain:/, '' ).replace( /^https?:\/\//, '' ).replace( /\/+$/, '' ).toLowerCase();
	const safe = bare.replace( /\//g, '_' ).replace( /[^a-z0-9._-]/g, '-' ).replace( /^[.-]+/, '' );
	if ( ! safe ) {
		throw new Error( `SITE_URL "${ siteUrl }" does not name a property` );
	}
	return safe;
}
