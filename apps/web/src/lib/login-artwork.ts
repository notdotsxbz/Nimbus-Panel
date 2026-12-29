// Public artwork only. Never persist terms, account details or auth responses.
const KEY="nimbus.login-artwork.v2";
const TTL=7*24*60*60*1000;
const MAX_IMAGE_LENGTH=128;
export function normalizeLoginArtwork(value:unknown):string[]{
  if(!Array.isArray(value))return [];
  return value.slice(0,4).filter((image):image is string=>typeof image==="string"&&image.length<=MAX_IMAGE_LENGTH&&/^\/api\/v1\/portal\/artwork\/[a-f0-9]{64}$/.test(image));
}
export function readLoginArtwork(storage:Pick<Storage,"getItem"|"removeItem">,now=Date.now()):string[]{
  try {
    const raw=storage.getItem(KEY);
    if(!raw)return [];
    if(raw.length>4*MAX_IMAGE_LENGTH+200){storage.removeItem(KEY);return [];}
    const cached=JSON.parse(raw);
    if(!Number.isFinite(cached.at)||cached.at>now||now-cached.at>TTL){storage.removeItem(KEY);return [];}
    return normalizeLoginArtwork(cached.images);
  }catch{return [];}
}
export function writeLoginArtwork(storage:Pick<Storage,"setItem"|"removeItem">,value:unknown,now=Date.now()){
  try{
    const images=normalizeLoginArtwork(value);
    if(images.length)storage.setItem(KEY,JSON.stringify({at:now,images}));
    else storage.removeItem(KEY);
  }catch{/* Disabled storage or quota: use fresh artwork in memory. */}
}

// Preload only previously published public artwork on login/register before
// React hydration. Never preload credentials, private API data or arbitrary URLs.
export const LOGIN_ARTWORK_PRELOAD_SCRIPT = `(()=>{try{
  if(!/^\\/(login|register)\\/?$/.test(location.pathname))return;
  const raw=localStorage.getItem("nimbus.login-artwork.v2");
  if(!raw||raw.length>712)return;
  const cache=JSON.parse(raw),now=Date.now();
  if(!Number.isFinite(cache.at)||cache.at>now||now-cache.at>604800000||!Array.isArray(cache.images))return;
  for(const url of [...new Set(cache.images.slice(0,4))]){
    if(typeof url!=="string"||!/^\\/api\\/v1\\/portal\\/artwork\\/[a-f0-9]{64}$/.test(url))continue;
    const link=document.createElement("link");link.rel="preload";link.as="image";link.href=url;document.head.appendChild(link);
  }
}catch{}})();`;
