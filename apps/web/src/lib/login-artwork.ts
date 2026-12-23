// Public artwork only. Never persist terms, account details or auth responses.
const KEY="nimbus.login-artwork.v1";
const TTL=60*60*1000;
const MAX_IMAGE_LENGTH=400040;
export function normalizeLoginArtwork(value:unknown):string[]{
  if(!Array.isArray(value))return [];
  return value.slice(0,4).filter((image):image is string=>typeof image==="string"&&image.length<=MAX_IMAGE_LENGTH&&/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image));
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
