importScripts("js/hymn-fades.js?v=1");

const HYMN_SOURCES = {"COTxChxsRWs":{"file":"Don Moen Live Concert.mp3","size":105789933,"clips":{"0":{"spans":[[621,10056960]],"ext":"mp3"},"432":{"spans":[[10369197,6552000]],"ext":"mp3"},"706":{"spans":[[16945389,5856192]],"ext":"mp3"},"951":{"spans":[[22825197,6528384]],"ext":"mp3"},"1224":{"spans":[[29377197,5904000]],"ext":"mp3"},"1471":{"spans":[[35305389,5976000]],"ext":"mp3"},"3356":{"spans":[[80545581,5735808]],"ext":"mp3"}}},"1ybTiOVDhLQ":{"file":"Don Moen Best Morning Worship Songs 2026 Playlist - Gospel Songs.mp3","size":175207582,"clips":{"0":{"spans":[[764,8160862]],"ext":"mp3"},"530":{"spans":[[12721978,6239922]],"ext":"mp3"},"791":{"spans":[[18985724,5999804]],"ext":"mp3"},"1042":{"spans":[[25009978,7919491]],"ext":"mp3"},"1922":{"spans":[[46129665,5760313]],"ext":"mp3"},"2163":{"spans":[[51913802,10224117]],"ext":"mp3"},"2883":{"spans":[[69193488,5807961]],"ext":"mp3"},"3126":{"spans":[[75025900,6071902]],"ext":"mp3"},"3380":{"spans":[[81121626,6384117]],"ext":"mp3"},"3647":{"spans":[[87529567,8616019]],"ext":"mp3"},"4007":{"spans":[[96169410,4320235]],"ext":"mp3"},"4470":{"spans":[[107281900,6935824]],"ext":"mp3"},"4760":{"spans":[[114241547,6360294]],"ext":"mp3"},"5026":{"spans":[[120625665,4848117]],"ext":"mp3"},"5229":{"spans":[[125497606,6071902]],"ext":"mp3"},"5483":{"spans":[[131593959,7343960]],"ext":"mp3"},"5790":{"spans":[[138961743,7152118]],"ext":"mp3"},"6089":{"spans":[[146137684,5952157]],"ext":"mp3"},"6338":{"spans":[[152113665,7392235]],"ext":"mp3"},"6646":{"spans":[[159505900,9984000]],"ext":"mp3"},"7063":{"spans":[[169513724,5688215]],"ext":"mp3"}}},"Kp-XfPtsReI":{"file":"Don Moen Nonstop Praise and Worship Playlist - DonMoenTV (youtube).mp3","size":120724500,"clips":{"4300":{"spans":[[69595905,53832],[69651561,159774],[69813159,159836],[69974819,159852],[70136495,159659],[70297978,159963],[70459765,159639],[70621228,159586],[70782638,159843],[70944305,159668],[71105797,159782],[71267403,159776],[71429003,159768],[71590595,159726],[71752145,159789],[71913758,159725],[72075307,159815],[72236946,159658],[72398428,159854],[72560106,159682],[72721612,159880],[72883316,159746],[73044886,159691],[73206401,159686],[73367911,159810],[73529545,159705],[73691074,159725],[73852623,159732],[74014179,159747],[74175750,159793],[74337367,159757],[74498948,159751],[74660523,159750],[74822097,159756],[74983677,98801]],"ext":"m4a"},"5309":{"spans":[[85924176,45018],[85971018,159711],[86132553,159959],[86294336,159697],[86455857,159703],[86617384,159627],[86778835,159698],[86940357,159937],[87102118,159592],[87263534,159864],[87425222,159686],[87586732,159837],[87748393,159683],[87909900,159717],[88071441,159846],[88233111,159837],[88394772,159634],[88556230,159888],[88717942,159655],[88879421,159818],[89041063,159600],[89202487,159716],[89364027,72416]],"ext":"m4a"}}}};
const HYMN_API = "https://don-moen-player-api.shinumaths989.workers.dev/api/songs/";
const HYMN_PREFIX = new URL("hymn-audio/", self.registration.scope).pathname;
const hymnHeaders = { "Accept-Ranges": "bytes", "Cache-Control": "no-store" };

const decodeBase64 = data => Uint8Array.from(atob(data), char => char.charCodeAt(0));
let hymnFadeData;

function loadHymnFades() {
  if (!hymnFadeData) {
    const compressed = new Blob([decodeBase64(HYMN_FADES)]);
    hymnFadeData = new Response(compressed.stream().pipeThrough(new DecompressionStream("gzip"))).json();
  }
  return hymnFadeData;
}

function applyMp3Fade(body, patches, from, to) {
  // The packaged offsets are delta-encoded unsigned varints, each followed
  // by a replacement byte. They change MP3 gain fields without re-encoding.
  const bytes = decodeBase64(patches);
  const relevant = [];
  let offset = 0;
  let cursor = 0;
  while (cursor < bytes.length) {
    let delta = 0;
    let shift = 0;
    let part;
    do {
      part = bytes[cursor++];
      delta |= (part & 0x7f) << shift;
      shift += 7;
    } while (part & 0x80);
    offset += delta;
    const value = bytes[cursor++];
    if (offset > to) break;
    if (offset >= from) relevant.push([offset, value]);
  }
  if (!relevant.length) return body;
  let position = from;
  let index = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      const end = position + chunk.length;
      while (index < relevant.length && relevant[index][0] < end) {
        const [offset, value] = relevant[index++];
        chunk[offset - position] = value;
      }
      position = end;
      controller.enqueue(chunk);
    }
  }));
}

async function handleHymnAudio(request, path) {
  if (path === "ready") {
    return new Response(null, { status: 204, headers: { "X-Hymn-Clips": "1", ...hymnHeaders } });
  }
  const route = /^([\w-]+)\/(\d+)$/.exec(path);
  const source = route && Object.hasOwn(HYMN_SOURCES, route[1]) && HYMN_SOURCES[route[1]];
  const clip = source && source.clips[route[2]];
  if (!clip) return new Response(null, { status: 404 });

  const fade = (await loadHymnFades())[route[1]][route[2]];
  const prefix = fade.prefix ? decodeBase64(fade.prefix) : new Uint8Array();
  const head = fade.head ? decodeBase64(fade.head) : new Uint8Array();
  const tail = fade.tail ? decodeBase64(fade.tail) : new Uint8Array();
  const spans = fade.spans || clip.spans;
  const total = prefix.length + head.length + tail.length + spans.reduce((sum, span) => sum + span[1], 0);
  const responseHeaders = { ...hymnHeaders, "Content-Type": clip.ext === "mp3" ? "audio/mpeg" : "audio/mp4" };

  const range = request.method === "GET" && request.headers.get("Range");
  const match = range && /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  let from = 0;
  let to = total - 1;
  if (range) {
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { ...responseHeaders, "Content-Range": "bytes */" + total } });
    if (match[1]) {
      from = Number(match[1]);
      if (match[2]) to = Math.min(to, Number(match[2]));
    } else from = Math.max(0, total - Number(match[2]));
    if (from > to) return new Response(null, { status: 416, headers: { ...responseHeaders, "Content-Range": "bytes */" + total } });
    responseHeaders["Content-Range"] = `bytes ${from}-${to}/${total}`;
  }
  responseHeaders["Content-Length"] = String(to - from + 1);
  if (request.method === "HEAD") return new Response(null, { headers: responseHeaders });

  const parts = [];
  function appendPart(bytes, offset) {
    const start = Math.max(from, offset);
    const end = Math.min(to + 1, offset + bytes.length);
    if (start < end) parts.push(bytes.subarray(start - offset, end - offset));
  }
  appendPart(prefix, 0);
  appendPart(head, prefix.length);
  let offset = prefix.length + head.length;
  const segments = [];
  for (const [sourceStart, length] of spans) {
    const start = Math.max(from, offset);
    const end = Math.min(to + 1, offset + length);
    if (start < end) segments.push([sourceStart + start - offset, end - start]);
    offset += length;
  }
  if (segments.length) {
    const origin = HYMN_API + encodeURIComponent(source.file);
    const originFrom = segments[0][0];
    const [lastStart, lastLength] = segments.at(-1);
    const originTo = lastStart + lastLength - 1;
    const originRange = `bytes=${originFrom}-${originTo}`;
    const cache = await caches.open(AUDIO_CACHE);
    const cached = await cache.match(origin, { ignoreVary: true });
    const data = cached
      ? await sliceCached(origin, cached, originRange).catch(() => null)
      : null;
    const response = data || await fetch(origin, { headers: { Range: originRange } });
    if (response.status !== 206 ||
        response.headers.get("Content-Range") !== `bytes ${originFrom}-${originTo}/${source.size}`) {
      return new Response(null, { status: 502 });
    }
    if (clip.ext === "mp3") {
      const body = applyMp3Fade(response.body, fade.patches, from, to);
      return new Response(body, { status: range ? 206 : 200, headers: responseHeaders });
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== originTo - originFrom + 1) return new Response(null, { status: 502 });
    for (const [start, length] of segments) {
      parts.push(bytes.subarray(start - originFrom, start - originFrom + length));
    }
  }
  appendPart(tail, offset);
  return new Response(new Blob(parts), { status: range ? 206 : 200, headers: responseHeaders });
}
