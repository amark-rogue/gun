;(function(){
	// Post-Quantum Hybrid Encryption (Phase 1) for SEA:
	// ML-KEM-768 + ECDH P-256 -> SHA-256 KDF -> AES-256-GCM with AAD-bound version & metadata.
	var SEA;
	try{ SEA = (typeof window !== 'undefined' && (window.SEA || (window.Gun && window.Gun.SEA))) || require('../sea'); }catch(e){}
	if(!SEA){ return }
	if(SEA.pq){ try{ module.exports = SEA.pq; }catch(e){} return }

	var nodeCrypto = null;
	if(typeof require === 'function' && 'undefined' === typeof window){
		try{ nodeCrypto = require('crypto'); }catch(e){}
	}

	var subtle = (nodeCrypto && nodeCrypto.webcrypto && nodeCrypto.webcrypto.subtle)
		|| (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle)
		|| (SEA.window && SEA.window.crypto && SEA.window.crypto.subtle);

	var TE = (typeof TextEncoder !== 'undefined') ? new TextEncoder() : new (require('util').TextEncoder)();
	var TD = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8') : new (require('util').TextDecoder)('utf-8');
	var has = Object.prototype.hasOwnProperty, customProvider = null, u;
	function own(o, k){ var v; return (o && 'object' === typeof o && u !== (v = o[k]) && has.call(o, k)) ? v : u }

	function toBytes(x){
		if(x instanceof Uint8Array){ return x }
		if(ArrayBuffer.isView(x)){ return new Uint8Array(x.buffer, x.byteOffset, x.byteLength) }
		if(x instanceof ArrayBuffer){ return new Uint8Array(x) }
		return new Uint8Array(x);
	}

	function toB64u(bytes){
		bytes = toBytes(bytes);
		if(typeof Buffer !== 'undefined'){
			return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
				.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		}
		var bin = '';
		for(var i = 0; i < bytes.length; i++){ bin += String.fromCharCode(bytes[i]); }
		return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	}

	function fromB64u(str){
		if('string' !== typeof str || !str || !/^[A-Za-z0-9_-]+$/.test(str)){
			throw new Error('Invalid base64url input');
		}
		var b64 = str.replace(/-/g, '+').replace(/_/g, '/');
		while(b64.length % 4){ b64 += '='; }
		if(typeof Buffer !== 'undefined'){
			return new Uint8Array(Buffer.from(b64, 'base64'));
		}
		var bin = atob(b64), out = new Uint8Array(bin.length);
		for(var i = 0; i < bin.length; i++){ out[i] = bin.charCodeAt(i); }
		return out;
	}

	function randBytes(len){
		if(nodeCrypto && nodeCrypto.randomBytes){
			return new Uint8Array(nodeCrypto.randomBytes(len));
		}
		var buf = new Uint8Array(len);
		var c = (typeof globalThis !== 'undefined' && globalThis.crypto) || (SEA.window && SEA.window.crypto);
		c.getRandomValues(buf);
		return buf;
	}

	function getBackend(){
		if(customProvider){ return customProvider }
		if(nodeCrypto && 'function' === typeof nodeCrypto.encapsulate && 'function' === typeof nodeCrypto.decapsulate){
			return {
				name: 'node-crypto',
				keygen: async function(){
					var kp = nodeCrypto.generateKeyPairSync('ml-kem-768');
					return {
						kpub: toB64u(kp.publicKey.export({ type: 'spki', format: 'der' })),
						kpriv: toB64u(kp.privateKey.export({ type: 'pkcs8', format: 'der' }))
					};
				},
				encapsulate: async function(kemB64u){
					var pubKey = nodeCrypto.createPublicKey({ key: Buffer.from(fromB64u(kemB64u)), format: 'der', type: 'spki' });
					var res = nodeCrypto.encapsulate(pubKey);
					return { kct: toB64u(res.ciphertext), ss: toBytes(res.sharedKey) };
				},
				decapsulate: async function(kctB64u, kprivB64u){
					var privKey = nodeCrypto.createPrivateKey({ key: Buffer.from(fromB64u(kprivB64u)), format: 'der', type: 'pkcs8' });
					var ss = nodeCrypto.decapsulate(privKey, Buffer.from(fromB64u(kctB64u)));
					return toBytes(ss);
				}
			};
		}
		if(subtle && 'function' === typeof subtle.encapsulateBits && 'function' === typeof subtle.decapsulateBits){
			return {
				name: 'webcrypto',
				keygen: async function(){
					var kp = await subtle.generateKey({ name: 'ML-KEM-768' }, true, ['encapsulateBits', 'decapsulateBits']);
					return {
						kpub: toB64u(await subtle.exportKey('spki', kp.publicKey)),
						kpriv: toB64u(await subtle.exportKey('pkcs8', kp.privateKey))
					};
				},
				encapsulate: async function(kemB64u){
					var pubKey = await subtle.importKey('spki', fromB64u(kemB64u), { name: 'ML-KEM-768' }, false, ['encapsulateBits']);
					var res = await subtle.encapsulateBits({ name: 'ML-KEM-768' }, pubKey);
					return { kct: toB64u(res.ciphertext), ss: toBytes(res.sharedKey) };
				},
				decapsulate: async function(kctB64u, kprivB64u){
					var privKey = await subtle.importKey('pkcs8', fromB64u(kprivB64u), { name: 'ML-KEM-768' }, false, ['decapsulateBits']);
					var ss = await subtle.decapsulateBits({ name: 'ML-KEM-768' }, privKey, fromB64u(kctB64u));
					return toBytes(ss);
				}
			};
		}
		return null;
	}

	function aadBytes(c, kct, epub){
		return TE.encode(JSON.stringify([c, kct, epub || '']));
	}

	async function deriveAesKey(ecdhSecret, mlkemShared, saltBytes, c, kct, epub){
		var info = JSON.stringify([c, ecdhSecret || '', toB64u(mlkemShared), kct, epub || '', toB64u(saltBytes)]);
		var raw = await subtle.digest({ name: 'SHA-256' }, TE.encode(info));
		return await subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
	}

	var pq = {};
	pq.supported = function(){
		return !!getBackend();
	};

	pq.use = function(provider){
		if(!provider){ customProvider = null; return pq }
		if('function' !== typeof provider.keygen || 'function' !== typeof provider.encapsulate || 'function' !== typeof provider.decapsulate){
			throw new Error('SEA.pq.use expects { keygen, encapsulate, decapsulate }');
		}
		customProvider = provider;
		return pq;
	};

	pq.keygen = async function(){
		var b = getBackend();
		if(!b){ throw new Error('ML-KEM-768 not supported in this runtime; register a fallback via SEA.pq.use()') }
		return await b.keygen();
	};

	pq.encapsulate = async function(recipient, senderPair){
		var b = getBackend();
		if(!b){ throw new Error('ML-KEM-768 not supported') }
		var kpub = ('string' === typeof recipient) ? recipient : own(recipient, 'kpub');
		if(!kpub){ throw new Error('Recipient ML-KEM public key (kpub) required') }
		var res = await b.encapsulate(kpub);
		var ecdh = '', epub = '', c = 'ML-KEM-768';
		var rEpub = own(recipient, 'epub'), sEpriv = own(senderPair, 'epriv'), sEpub = own(senderPair, 'epub');
		if(rEpub && sEpriv && sEpub){
			ecdh = await SEA.secret(rEpub, senderPair);
			if(!ecdh){ throw new Error('ECDH shared secret derivation failed') }
			epub = sEpub;
			c = 'ML-KEM-768+ECDH-P256';
		}
		return { c: c, kct: res.kct, ss: toBytes(res.ss), ecdh: ecdh, epub: epub };
	};

	pq.decapsulate = async function(kct, recipientPair, senderEpub, c){
		var b = getBackend();
		if(!b){ throw new Error('ML-KEM-768 not supported') }
		var fnI = own(recipientPair, 'I');
		var me = ('function' === typeof fnI) ? fnI() : recipientPair;
		var kpriv = own(me, 'kpriv');
		if(!kpriv){ throw new Error('Recipient ML-KEM private key (kpriv) required') }
		var ss = await b.decapsulate(kct, kpriv);
		var ecdh = '';
		if('ML-KEM-768+ECDH-P256' === c){
			if(!senderEpub || !own(me, 'epriv') || !own(me, 'epub')){
				throw new Error('Sender epub and recipient epriv/epub required for hybrid ML-KEM+ECDH decryption');
			}
			ecdh = await SEA.secret(senderEpub, me);
			if(!ecdh){ throw new Error('ECDH shared secret derivation failed') }
		} else if('ML-KEM-768' !== c){
			throw new Error('Unsupported PQ curve: ' + c);
		}
		return { ss: toBytes(ss), ecdh: ecdh };
	};

	pq.encrypt = async function(data, pair, cb, opt){ try{
		if(cb && 'object' === typeof cb && !opt){ opt = cb; cb = u; }
		opt = opt || {};
		if(u === data){ throw '`undefined` not allowed.' }
		var msg = ('string' === typeof data) ? data : JSON.stringify(data);
		var pC = own(pair, 'c'), pKct = own(pair, 'kct'), pK = own(pair, 'k');
		var cap = (pC && pKct && pK)
			? { c: pC, kct: pKct, ss: fromB64u(pK), ecdh: own(pair, 'ecdh') || '', epub: own(pair, 'epub') || '' }
			: await pq.encapsulate(pair, own(pair, 'epriv') ? pair : u);
		var salt = randBytes(9), iv = randBytes(12);
		var aes = await deriveAesKey(cap.ecdh, cap.ss, salt, cap.c, cap.kct, cap.epub);
		var aad = aadBytes(cap.c, cap.kct, cap.epub);
		var ct = await subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: 128 }, aes, TE.encode(msg));
		var r = {c: cap.c, kct: cap.kct, ct: toB64u(ct), iv: toB64u(iv), s: toB64u(salt)};
		if(!opt.raw){ r = 'SEA' + JSON.stringify(r); }
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){
		console.log(e);
		SEA.err = e;
		if(SEA.throw){ throw e }
		if(cb){ cb() }
		return;
	}};

	pq.decrypt = async function(data, pair, cb, opt){ try{
		if(cb && 'object' === typeof cb && !opt){ opt = cb; cb = u; }
		opt = opt || {};
		var json = data;
		if('string' === typeof data){
			if('SEA{' === data.slice(0, 4)){ data = data.slice(3); }
			json = JSON.parse(data);
		}
		var jC = own(json, 'c'), jKct = own(json, 'kct'), jIv = own(json, 'iv'), jS = own(json, 's'), jCt = own(json, 'ct');
		if(!jC || !jKct || !jIv || !jS || !jCt){
			throw 'Could not decrypt';
		}
		var epub = '';
		if('ML-KEM-768+ECDH-P256' === jC){
			if('function' === typeof own(pair, 'I')){
				epub = own(pair, 'peer') || own(pair, 'epub') || '';
			} else if(own(pair, 'epub')){
				epub = own(pair, 'epub'); // self-encrypted
			} else {
				throw 'Could not decrypt';
			}
		}
		var dec = await pq.decapsulate(jKct, pair, epub, jC);
		var salt = fromB64u(jS), iv = fromB64u(jIv), ct = fromB64u(jCt);
		var aes = await deriveAesKey(dec.ecdh, dec.ss, salt, jC, jKct, epub);
		var aad = aadBytes(jC, jKct, epub);
		var pt = await subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: 128 }, aes, ct);
		var raw = TD.decode(pt), r = raw;
		if(!opt.skipParse){
			try{ r = JSON.parse(raw); }catch(e){ r = raw; }
		}
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){
		console.log(e);
		SEA.err = e;
		if(SEA.throw){ throw e }
		if(cb){ cb() }
		return;
	}};

	SEA.encrypt.pq = async function(data, pair, cb, opt){
		return await pq.encrypt(data, pair, cb, opt);
	};
	SEA.decrypt.pq = async function(json, pair, cb, opt){
		return await pq.decrypt(json, pair, cb, opt);
	};
	SEA.secret.pq = async function(key, pair, cb, opt){
		var cap = await pq.encapsulate(key, pair);
		var r = {c: cap.c, kct: cap.kct, k: toB64u(cap.ss)};
		if(cap.epub){ r.epub = cap.epub; }
		if(own(key, 'epub')){ Object.defineProperty(r, 'peer', { value: own(key, 'epub'), enumerable: false }); }
		if(cap.ecdh){ Object.defineProperty(r, 'ecdh', { value: cap.ecdh, enumerable: false }); }
		if(pair){ Object.defineProperty(r, 'I', { value: function(){ return pair }, enumerable: false }); }
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	};

	// P-384 (Phase 0): bigger curve for SEA identities, same base64url "x.y" key format.
	// Loading this file makes SEA.pair() make P-384 ECDSA + ECDH keys (SEA.pair(cb, {curve: 'P-256'}) or pq.curve = 'P-256' for old ones).
	// sign/verify/secret pick the curve by key length: P-256 x/y are 43 chars, P-384 are 64. Old P-256 users, sigs & certs keep working.
	// P-384 sigs are ES384 (ECDSA SHA-384, raw r|s, 96 bytes), same {m, s} SEA shape. P-384 secret = SHA-256(ECDH bits), same 43 char AES key shape.
	// Mixed curve ECDH (P-256 epub + P-384 epriv) can't work, so SEA.secret errors (SEA.err) & returns undefined. ~pub souls just get longer (~129 vs ~87 chars).
	// TODO Phase 1: long term ML-DSA root key signs a small key log of short lived P-384 data keys, each committing to the hash of the next (pre-rotation), then batch sign writes.
	var c384 = pq.p384 = function(k){ return 'string' == typeof k && 64 === k.split('.')[0].length }
	var EC = {name: 'ECDSA', namedCurve: 'P-384'}, ES = {name: 'ECDSA', hash: {name: 'SHA-384'}}, DH = {name: 'ECDH', namedCurve: 'P-384'};
	function jwk(pub, d){ pub = pub.split('.'); var k = {kty: 'EC', crv: 'P-384', x: pub[0], y: pub[1], ext: true}; if(d){ k.d = d } return k }
	function str(m){ return TE.encode('string' == typeof m? m : JSON.stringify(m)) }
	function fail(e, cb){ console.log(e); SEA.err = e; if(SEA.throw){ throw e } if(cb){ cb() } }
	async function keys(alg, use){
		var kp = await subtle.generateKey(alg, true, use), j = await subtle.exportKey('jwk', kp.publicKey);
		return {pub: j.x+'.'+j.y, priv: (await subtle.exportKey('jwk', kp.privateKey)).d};
	}
	pq.curve = 'P-384';
	var pair = SEA.pair, sign = SEA.sign, verify = SEA.verify, secret = SEA.secret;

	SEA.pair = Object.assign(async function(cb, opt){ try{
		if(cb && 'object' === typeof cb && !opt){ opt = cb; cb = u; }
		opt = opt || {};
		if('P-384' !== (opt.curve || pq.curve)){ return await pair(cb, opt) }
		var sa = await keys(EC, ['sign', 'verify']), dh = await keys(DH, ['deriveBits']);
		var r = {pub: sa.pub, priv: sa.priv, epub: dh.pub, epriv: dh.priv};
		if(false !== opt.pq && SEA.pair.pq){ await SEA.pair.pq(r) }
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){ return fail(e, cb) }}, pair);

	SEA.sign = Object.assign(async function(data, p, cb, opt){ try{
		opt = (opt && 'object' === typeof opt)? opt : {};
		if(!own(p, 'priv') && !opt.priv && SEA.I){ p = await SEA.I(null, {what: data, how: 'sign', why: opt.why}) }
		if(!c384(own(p, 'pub'))){ return await sign(data, p, cb, opt) }
		if(u === data){ throw '`undefined` not allowed.' }
		var json = await SEA.opt.parse(data), check = (u === opt.check)? json : opt.check, r;
		if((SEA.opt.check(check) || (own(check, 's') && u !== own(check, 'm'))) && u !== await SEA.verify(check, p)){ // don't sign if we already signed it.
			r = await SEA.opt.parse(check);
		} else {
			var key = await subtle.importKey('jwk', jwk(p.pub, own(p, 'priv') || opt.priv), EC, false, ['sign']);
			r = {m: json, s: SEA.Buffer.from(await subtle.sign(ES, key, str(json)), 'binary').toString(opt.encode || 'base64')};
		}
		if(!opt.raw){ r = 'SEA' + JSON.stringify(r) }
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){ return fail(e, cb) }}, sign);

	SEA.verify = Object.assign(async function(data, p, cb, opt){ try{
		var pub = ('string' === typeof p)? p : own(p, 'pub');
		if(!c384(pub)){ return await verify(data, p, cb, opt) }
		opt = (opt && 'object' === typeof opt)? opt : {};
		var json = await SEA.opt.parse(data), r;
		if(json && 'object' === typeof json && 'string' === typeof own(json, 's') && u !== own(json, 'm') && !own(json, 'c')){
			var key = await subtle.importKey('jwk', jwk(pub), EC, false, ['verify']);
			if(await subtle.verify(ES, key, new Uint8Array(SEA.Buffer.from(json.s, opt.encode || 'base64')), str(json.m))){ r = await SEA.opt.parse(json.m) }
		}
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){ return fail(e, cb) }}, verify);

	SEA.secret = Object.assign(async function(key, p, cb, opt){ try{
		var pub = (key && own(key, 'epub')) || key, epub = own(p, 'epub');
		if(!own(p, 'epriv') || (own(key, 'kpub') && false !== own(opt, 'pq')) || !(c384(pub) || c384(epub))){ return await secret(key, p, cb, opt) }
		if(!c384(pub) || !c384(epub)){ throw 'Mixed curve secret: P-256 and P-384 keys can not mix.' }
		var them = await subtle.importKey('jwk', jwk(pub), DH, false, []);
		var me = await subtle.importKey('jwk', jwk(epub, p.epriv), DH, false, ['deriveBits']);
		var r = toB64u(await subtle.digest('SHA-256', await subtle.deriveBits({name: 'ECDH', public: them}, me, 384)));
		if(cb){ try{ cb(r) }catch(e){ console.log(e) } }
		return r;
	}catch(e){ return fail(e, cb) }}, secret);


	SEA.pq = pq;
	SEA.seal = SEA.seal || pq.encrypt;
	SEA.open = SEA.open || pq.decrypt;
	try{ module.exports = pq; }catch(e){}
}());
