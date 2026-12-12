// The arithmetic behind compare_periods and top_movers. Pure: rows in, rows out.

import { addDays, daysBetween } from '../dates.js';
import type { SearchAnalyticsRow } from './client.js';

export interface Period {
	startDate: string;
	endDate: string;
}

export interface Numbers {
	clicks: number;
	impressions: number;
	ctr: number;
	position: number;
}

export interface Compared {
	keys: string[];
	// null: the key is not in that period's rows. It had no impressions, or it
	// fell below the row limit, or Google withheld it.
	current: Numbers | null;
	previous: Numbers | null;
	// current minus previous. Clicks and impressions count a missing side as
	// 0; ctr and position are null unless both sides are there.
	change: { clicks: number; impressions: number; ctr: number | null; position: number | null };
}

// The period of the same length that ends the day before `period` starts.
export function previousPeriod( period: Period ): Period {
	const endDate = addDays( period.startDate, -1 );
	return { startDate: addDays( endDate, -( daysBetween( period.startDate, period.endDate ) - 1 ) ), endDate };
}

const numbers = ( row: SearchAnalyticsRow ): Numbers => ( { clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position } );

// Floating point leaves 0.30000000000000004; six decimals is more than Google reports.
const round = ( n: number ): number => Math.round( n * 1e6 ) / 1e6;

// Joins two periods' rows on their keys. Sorted by current clicks, then
// current impressions, then previous clicks, then the keys.
export function compareRows( current: SearchAnalyticsRow[], previous: SearchAnalyticsRow[] ): Compared[] {
	const id = ( row: SearchAnalyticsRow ): string => JSON.stringify( row.keys ?? [] );
	const before = new Map( previous.map( ( row ) => [ id( row ), row ] ) );
	const out: Compared[] = [];
	const one = ( keys: string[], now: SearchAnalyticsRow | undefined, then: SearchAnalyticsRow | undefined ): Compared => ( {
		keys,
		current: now ? numbers( now ) : null,
		previous: then ? numbers( then ) : null,
		change: {
			clicks: ( now?.clicks ?? 0 ) - ( then?.clicks ?? 0 ),
			impressions: ( now?.impressions ?? 0 ) - ( then?.impressions ?? 0 ),
			ctr: now && then ? round( now.ctr - then.ctr ) : null,
			position: now && then ? round( now.position - then.position ) : null,
		},
	} );
	for ( const row of current ) {
		const key = id( row );
		out.push( one( row.keys ?? [], row, before.get( key ) ) );
		before.delete( key );
	}
	for ( const row of before.values() ) {
		out.push( one( row.keys ?? [], undefined, row ) );
	}
	const by = ( c: Compared ): number[] => [ c.current?.clicks ?? -1, c.current?.impressions ?? -1, c.previous?.clicks ?? -1 ];
	return out.sort( ( a, b ) => {
		const [ x, y ] = [ by( a ), by( b ) ];
		for ( let i = 0; i < x.length; i++ ) {
			if ( x[ i ] !== y[ i ] ) {
				return y[ i ]! - x[ i ]!;
			}
		}
		return JSON.stringify( a.keys ) < JSON.stringify( b.keys ) ? -1 : 1;
	} );
}

// The biggest gains and the biggest losses in one metric. A row that did not
// change is in neither list.
export function movers( rows: Compared[], metric: 'clicks' | 'impressions', limit: number ): { up: Compared[]; down: Compared[] } {
	const tie = ( a: Compared, b: Compared ): number => JSON.stringify( a.keys ) < JSON.stringify( b.keys ) ? -1 : 1;
	const up = rows.filter( ( r ) => r.change[ metric ] > 0 ).sort( ( a, b ) => b.change[ metric ] - a.change[ metric ] || tie( a, b ) ).slice( 0, limit );
	const down = rows.filter( ( r ) => r.change[ metric ] < 0 ).sort( ( a, b ) => a.change[ metric ] - b.change[ metric ] || tie( a, b ) ).slice( 0, limit );
	return { up, down };
}
