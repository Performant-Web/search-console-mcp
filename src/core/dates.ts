// Dates are YYYY-MM-DD strings, and "now" is always passed in.

const DAY = 86_400_000;

export const isoDate = ( ms: number ): string => new Date( ms ).toISOString().slice( 0, 10 );

export function addDays( date: string, days: number ): string {
	return isoDate( Date.parse( `${ date }T00:00:00Z` ) + days * DAY );
}

// How many days from `start` to `end`, both included.
export function daysBetween( start: string, end: string ): number {
	return Math.round( ( Date.parse( `${ end }T00:00:00Z` ) - Date.parse( `${ start }T00:00:00Z` ) ) / DAY ) + 1;
}

// Search Console's numbers for a day settle about two days later, so the
// newest day worth asking for is two days ago.
export function settledDate( now: number, lagDays = 2 ): string {
	return isoDate( now - lagDays * DAY );
}
