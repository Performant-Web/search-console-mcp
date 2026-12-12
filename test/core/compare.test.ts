import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, settledDate } from '../../src/core/dates.js';
import { compareRows, movers, previousPeriod } from '../../src/core/search-console/compare.js';

const row = ( key: string, clicks: number, impressions: number, position = 5 ) => ( { keys: [ key ], clicks, impressions, ctr: impressions ? clicks / impressions : 0, position } );

describe( 'dates', () => {
	it( 'counts days across a month and a year end', () => {
		expect( addDays( '2026-12-31', 1 ) ).toBe( '2027-01-01' );
		expect( addDays( '2026-03-01', -1 ) ).toBe( '2026-02-28' );
		expect( daysBetween( '2026-11-13', '2026-12-10' ) ).toBe( 28 );
		expect( daysBetween( '2026-12-10', '2026-12-10' ) ).toBe( 1 );
	} );

	it( 'takes two days ago as the newest settled day', () => {
		expect( settledDate( Date.parse( '2026-12-12T11:07:00Z' ) ) ).toBe( '2026-12-10' );
	} );
} );

describe( 'previousPeriod', () => {
	it( 'is the same number of days, ending the day before', () => {
		expect( previousPeriod( { startDate: '2026-11-13', endDate: '2026-12-10' } ) ).toEqual( { startDate: '2026-10-16', endDate: '2026-11-12' } );
		expect( previousPeriod( { startDate: '2026-12-10', endDate: '2026-12-10' } ) ).toEqual( { startDate: '2026-12-09', endDate: '2026-12-09' } );
	} );
} );

describe( 'compareRows', () => {
	it( 'joins on the keys and reports the change', () => {
		const rows = compareRows( [ row( 'a', 10, 100, 4 ), row( 'b', 3, 30, 7.5 ) ], [ row( 'a', 6, 120, 6 ), row( 'c', 2, 50 ) ] );
		expect( rows ).toEqual( [
			{ keys: [ 'a' ], current: { clicks: 10, impressions: 100, ctr: 0.1, position: 4 }, previous: { clicks: 6, impressions: 120, ctr: 0.05, position: 6 }, change: { clicks: 4, impressions: -20, ctr: 0.05, position: -2 } },
			{ keys: [ 'b' ], current: { clicks: 3, impressions: 30, ctr: 0.1, position: 7.5 }, previous: null, change: { clicks: 3, impressions: 30, ctr: null, position: null } },
			{ keys: [ 'c' ], current: null, previous: { clicks: 2, impressions: 50, ctr: 0.04, position: 5 }, change: { clicks: -2, impressions: -50, ctr: null, position: null } },
		] );
	} );

	it( 'joins on every key, in order', () => {
		const rows = compareRows(
			[ { keys: [ '/a', 'MOBILE' ], clicks: 1, impressions: 2, ctr: 0.5, position: 1 } ],
			[ { keys: [ '/a', 'DESKTOP' ], clicks: 1, impressions: 2, ctr: 0.5, position: 1 } ],
		);
		expect( rows.map( ( r ) => [ r.keys, r.current !== null, r.previous !== null ] ) ).toEqual( [ [ [ '/a', 'MOBILE' ], true, false ], [ [ '/a', 'DESKTOP' ], false, true ] ] );
	} );

	it( 'gives the same order whatever order the rows came in', () => {
		const current = [ row( 'b', 1, 5 ), row( 'a', 1, 5 ), row( 'c', 2, 5 ) ];
		const keys = ( rows: ReturnType<typeof compareRows> ) => rows.map( ( r ) => r.keys[ 0 ] );
		expect( keys( compareRows( current, [] ) ) ).toEqual( [ 'c', 'a', 'b' ] );
		expect( keys( compareRows( [ ...current ].reverse(), [] ) ) ).toEqual( [ 'c', 'a', 'b' ] );
	} );

	it( 'is empty for two empty periods', () => {
		expect( compareRows( [], [] ) ).toEqual( [] );
	} );
} );

describe( 'movers', () => {
	const rows = compareRows(
		[ row( 'up-big', 50, 500 ), row( 'up-small', 6, 900 ), row( 'same', 4, 40 ), row( 'new', 3, 10 ) ],
		[ row( 'up-big', 10, 400 ), row( 'up-small', 5, 100 ), row( 'same', 4, 40 ), row( 'down', 9, 90 ), row( 'gone', 20, 300 ) ],
	);

	it( 'ranks the biggest gains and the biggest losses, leaving out what did not move', () => {
		const { up, down } = movers( rows, 'clicks', 10 );
		expect( up.map( ( r ) => [ r.keys[ 0 ], r.change.clicks ] ) ).toEqual( [ [ 'up-big', 40 ], [ 'new', 3 ], [ 'up-small', 1 ] ] );
		expect( down.map( ( r ) => [ r.keys[ 0 ], r.change.clicks ] ) ).toEqual( [ [ 'gone', -20 ], [ 'down', -9 ] ] );
	} );

	it( 'ranks by the metric asked for and cuts at the limit', () => {
		const { up, down } = movers( rows, 'impressions', 1 );
		expect( up.map( ( r ) => r.keys[ 0 ] ) ).toEqual( [ 'up-small' ] );
		expect( down.map( ( r ) => r.keys[ 0 ] ) ).toEqual( [ 'gone' ] );
	} );
} );
