;(function(){
	// Storage cap for RAD stores (Node fs, browser IndexedDB, or any {get,put,del,list}).
	// Gun({ cap: '1gb' }) or GUN_CAP=1gb. Default when set: err when full.
	// cap: { size: '1gb', full: 'err'|'drop'|'reset', every: '7d' }
	var Gun = (typeof window !== "undefined")? window.Gun : require('../gun');
	var fs, path, u;
	try{ fs = require('fs'); path = require('path') }catch(e){}

	Gun.on('create', function(root){
		this.to.next(root);
		var opt = root.opt, cap = conf(opt);
		if(!cap){ return }
		if(!hook(opt, cap)){
			var slot;
			Object.defineProperty(opt, 'store', {
				configurable: true,
				enumerable: true,
				get: function(){ return slot },
				set: function(v){ slot = v; hook(opt, cap) }
			});
		}
	});

	function hook(opt, cap){
		var s = opt.store;
		if(!s || !s.put || s.cap){ return !!s && !!s.put }
		wrap(s, cap, opt);
		return true;
	}

	function conf(opt){
		var env = (typeof process != 'undefined' && process.env) || empty;
		var c = opt.cap, full, every, n;
		if(u === c){ c = env.GUN_CAP }
		if(!c && 0 !== c){ return }
		if(c && 'object' === typeof c){
			n = c.size || c.at || c.bytes || c.limit;
			full = c.full; every = c.every;
		} else {
			n = c; full = opt.full; every = opt.every;
		}
		n = bytes(n);
		if(!n){ return }
		full = (full || env.GUN_FULL || 'err')+'';
		if('oldest' === full){ full = 'drop' }
		if('wipe' === full || 'clear' === full){ full = 'reset' }
		every = ms(every || env.GUN_EVERY);
		return {n: n, full: full, every: every};
	}

	function wrap(store, cap, opt){
		store.cap = cap;
		var put = store.put, del = store.del, move = store.move;
		var used = 0, sizes = Object.create(null), at = Object.create(null);
		var on, wait = [], empty = Object.create(null);

		store.put = function(file, data, cb){
			cb = cb || noop;
			var n = len(data);
			ready(function(){
				if(n > cap.n){ return cb('ENOSPC') }
				var more = n - (sizes[file] || 0);
				if(used + more <= cap.n){ return write() }
				if('drop' === cap.full){
					return evict(more, file, function(err){
						if(err || used + more > cap.n){ return cb(err || 'ENOSPC') }
						write();
					});
				}
				if('reset' === cap.full){
					return wipe(function(){ write() });
				}
				cb('ENOSPC');
				function write(){
					put.call(store, file, data, function(err, ok){
						if(!err){ credit(file, n) }
						cb(err, ok);
					});
				}
			});
		};

		if(del){
			store.del = function(file, cb){
				del.call(store, file, function(err, ok){
					if(!err){ debit(file) }
					cb && cb(err, ok);
				});
			};
		}

		if(move){
			store.move = function(from, to, cb){
				move.call(store, from, to, function(err, ok){
					if(!err && from !== to){
						sizes[to] = sizes[from] || 0;
						at[to] = at[from] || +new Date;
						delete sizes[from]; delete at[from];
					}
					cb && cb(err, ok);
				});
			};
		}

		function credit(file, n){
			used += n - (sizes[file] || 0);
			sizes[file] = n;
			at[file] = +new Date;
		}
		function debit(file){
			used -= sizes[file] || 0;
			if(used < 0){ used = 0 }
			delete sizes[file]; delete at[file];
		}

		function evict(need, skip, cb){
			var list = Object.keys(sizes).sort(function(a,b){ return (at[a]||0) - (at[b]||0) }), i = 0;
			(function next(){
				if(used + need <= cap.n){ return cb() }
				var f = list[i++];
				if(!f){ return cb('ENOSPC') }
				if(f === skip || !store.del){ return next() }
				store.del(f, function(){ next() });
			}());
		}

		function wipe(cb){
			var files = Object.keys(sizes), left, i;
			function fin(){
				used = 0; sizes = Object.create(null); at = Object.create(null);
				cb && cb();
			}
			if(store.list){
				files = [];
				return store.list(function(file){
					if(file){ files.push(file); return }
					drop(files, fin);
				});
			}
			drop(files, fin);
			function drop(list, done){
				if(!store.del || !list.length){ return done() }
				left = list.length;
				for(i = 0; i < list.length; i++){ (function(f){
					store.del(f, function(){ if(!--left){ done() } });
				}(list[i])) }
			}
		}

		function ready(fn){
			if(on){ return fn() }
			wait.push(fn);
		}
		function go(){
			on = 1;
			while(wait.length){ wait.shift()() }
		}

		scan(store, opt, sizes, at, function(n){
			used = n;
			if(typeof console != 'undefined'){ console.log('Storage cap', cap.n, cap.full, 'used', used) }
			go();
		});

		if(cap.every){
			var tick = setInterval(function(){ if(on){ wipe() } }, cap.every);
			if(tick && tick.unref){ tick.unref() }
		}
	}

	function scan(store, opt, sizes, at, cb){
		var used = 0, left = 1;
		function one(file, n, t){
			n = n || 0;
			sizes[file] = n;
			at[file] = t || at[file] || 0;
			used += n;
		}
		function done(){
			if(--left){ return }
			cb(used);
		}
		if(store.list){
			store.list(function(file){
				if(!file){ return done() }
				left++;
				var st = stat(opt, file);
				if(st){ one(file, st.size, st.mtimeMs || +st.mtime); return done() }
				store.get(file, function(err, data){
					one(file, len(data), 0);
					done();
				});
			});
			return;
		}
		if(idb(opt, sizes, at, cb)){ return }
		if(typeof navigator != 'undefined' && navigator.storage && navigator.storage.estimate){
			return navigator.storage.estimate().then(function(q){
				used = q.usage || 0;
				cb(used);
			}, function(){ cb(0) });
		}
		cb(0);
	}

	function idb(opt, sizes, at, cb){
		var IDB = opt.indexedDB || (typeof indexedDB != 'undefined' && indexedDB);
		if(!IDB){ return }
		try{
			var req = IDB.open(String(opt.file || 'radata'), 1), used = 0;
			req.onerror = function(){ cb(0) };
			req.onsuccess = function(){
				var db = req.result;
				try{
					var tx = db.transaction([opt.file || 'radata'], 'readonly');
					var obj = tx.objectStore(opt.file || 'radata');
					var cur = obj.openCursor();
					cur.onerror = function(){ try{ db.close() }catch(e){} cb(used) };
					cur.onsuccess = function(){
						var c = cur.result;
						if(!c){ try{ db.close() }catch(e){} return cb(used) }
						var n = len(c.value);
						sizes[c.key] = n;
						at[c.key] = 0;
						used += n;
						c.continue();
					};
				}catch(e){ try{ db.close() }catch(e2){} cb(0) }
			};
			return true;
		}catch(e){ return }
	}

	function stat(opt, file){
		if(!fs || !opt.file){ return }
		try{ return fs.statSync(path.join(opt.file, file)) }catch(e){}
	}

	function len(data){
		if(u === data || null === data){ return 0 }
		if(typeof Buffer != 'undefined' && Buffer.byteLength){
			if(Buffer.isBuffer(data)){ return data.length }
			if('string' === typeof data){ return Buffer.byteLength(data) }
			if(data && data.byteLength){ return data.byteLength }
			try{ return Buffer.byteLength(JSON.stringify(data)) }catch(e){ return 0 }
		}
		if(typeof Blob != 'undefined' && data instanceof Blob){ return data.size }
		if(data && data.byteLength){ return data.byteLength }
		var s = ('string' === typeof data)? data : '';
		if(!s){ try{ s = JSON.stringify(data) || '' }catch(e){ return 0 } }
		if(typeof TextEncoder != 'undefined'){ return new TextEncoder().encode(s).length }
		return s.length;
	}

	function bytes(n){
		if('number' === typeof n){ return n > 0 ? n : 0 }
		n = (n+'').toLowerCase().replace(/\s+/g, '');
		var m = /^([0-9]*\.?[0-9]+)(tb|tib|gb|gib|mb|mib|kb|kib|b)?$/.exec(n);
		if(!m){ return 0 }
		var u = m[2] || 'b', x = parseFloat(m[1]);
		if('kb' === u || 'kib' === u){ x *= 1024 }
		else if('mb' === u || 'mib' === u){ x *= 1024*1024 }
		else if('gb' === u || 'gib' === u){ x *= 1024*1024*1024 }
		else if('tb' === u || 'tib' === u){ x *= 1024*1024*1024*1024 }
		return Math.floor(x);
	}

	function ms(n){
		if(!n && 0 !== n){ return }
		if('number' === typeof n){ return n > 0 ? n : u }
		n = (n+'').toLowerCase().replace(/\s+/g, '');
		var m = /^([0-9]*\.?[0-9]+)(ms|s|m|h|d)?$/.exec(n);
		if(!m){ return }
		var u2 = m[2] || 'ms', x = parseFloat(m[1]);
		if('s' === u2){ x *= 1000 }
		else if('m' === u2){ x *= 60*1000 }
		else if('h' === u2){ x *= 60*60*1000 }
		else if('d' === u2){ x *= 24*60*60*1000 }
		return x > 0 ? Math.floor(x) : u;
	}

	var empty = Object.create(null), noop = function(){};
}());
