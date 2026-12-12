// The search-console module: Google Search Console for every property the
// service account has been added to.

import type { Fetch } from '../google.js';
import type { Module } from '../tool.js';
import { searchConsole } from './client.js';
import { tools } from './tools.js';

export function searchConsoleModule( { serviceAccountKey, allowWrites, fetcher }: { serviceAccountKey: string; allowWrites: boolean; fetcher?: Fetch } ): Module {
	const sc = searchConsole( { serviceAccountKey, fetcher } );
	return {
		name: 'search-console',
		instructions: `Google Search Console. Call sites first: it lists the properties this deployment can read, and every other tool takes one of them as siteUrl. search_analytics, inspect_url and the sitemaps tools are the API's own methods and take its own fields; compare_periods, page_history and top_movers are shortcuts built on search_analytics. sitemaps_submit needs confirm: true${ allowWrites ? ', and so does sitemaps_delete' : '' }.`,
		...tools( sc, { allowWrites } ),
		lastStatus: () => sc.api.lastStatus,
		resetStatus: () => {
			sc.api.lastStatus = 0;
		},
	};
}
