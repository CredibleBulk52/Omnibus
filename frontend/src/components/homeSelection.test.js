import {seriesBlurb,withBlurbs,dailyItem, publicRuns, runDestination, rotatedItem} from './homeSelection';
test('spotlights stay stable across ordering and handle missing catalogs',()=>{expect(dailyItem([{id:9},{id:1}],0)).toEqual(dailyItem([{id:1},{id:9}],0));expect(dailyItem([],0)).toBeNull();expect(publicRuns({})).toEqual([]);expect(publicRuns({recommended:[{id:2}],award_winning:[{id:1}]})).toEqual([{id:2}]);expect(publicRuns({recommended:[],award_winning:[{id:1}],other:[{id:1}]})).toHaveLength(1);});
test('linked Top Shelf runs retain their event destination',()=>{expect(runDestination({id:8,event_id:4})).toBe('/events/4');expect(runDestination({id:8})).toBe('/canon/run/8');});

test('daily and manual picks traverse a shuffled catalog without repeats',()=>{const pool=Array.from({length:20},(_,id)=>({id}));const daily=pool.map((_,day)=>dailyItem(pool,day).id);expect(new Set(daily).size).toBe(pool.length);expect(daily).not.toEqual(pool.map(x=>x.id));expect(dailyItem([...pool].reverse(),3)).toEqual(dailyItem(pool,3));const initial=dailyItem(pool,3);const manual=pool.map((_,step)=>rotatedItem(pool,initial,step).id);expect(new Set(manual).size).toBe(pool.length);expect(rotatedItem(pool,initial,20)).toEqual(initial);});
test('the Browse series card leaves out Comic Vine edition notes and prefers series with a story to tell',()=>{
  const cv='The story that finally reveals the conspiracies behind the entire Ultimate Universe!Collected in Ultimate Origins.Non-U.S. Collected EditionsColeccionable Ultimate - Ultimate Origins: El Comienzo Del Universo (Spanish)Translated into Spanish.';
  expect(seriesBlurb(cv)).toBe('The story that finally reveals the conspiracies behind the entire Ultimate Universe!');
  expect(seriesBlurb('Collected Editions: Vol 1')).toBe('');
  const good={id:1,seriesJson:{description_text:'A long-running story about a detective in a flooded city who keeps her notes in a dry tin.'}},bare={id:2,metadata:{summary:'Collected Editions: Vol 1'}};
  expect(withBlurbs([bare,good])).toEqual([good]);
  expect(withBlurbs([bare])).toEqual([bare]);
});
