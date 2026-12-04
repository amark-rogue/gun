var expect = global.expect = require("../expect");
try{ require('../../lib/fsrm')('radatapq') }catch(e){}
var Gun = require('../../gun');
require('../../lib/store');
require('../../lib/rfs');
require('../../sea');
require('../../lib/pq');
var SEA = Gun.SEA;

describe('SEA P-384', function(){
	this.timeout(1000 * 20);
	var a, b, old;

	it('pair', async function(){
		a = await SEA.pair(); b = await SEA.pair(); old = await SEA.pair(null, {curve: 'P-256'});
		[a.pub, a.epub].forEach(function(k){ k = k.split('.'); expect(k.length).to.be(2); expect(k[0].length).to.be(64); expect(k[1].length).to.be(64) });
		expect(a.priv.length).to.be(64);
		expect(a.epriv.length).to.be(64);
		expect(old.pub.split('.')[0].length).to.be(43);
		expect(SEA.pq.p384(a.pub)).to.be(true);
		expect(SEA.pq.p384(old.pub)).to.be(false);
	});

	it('sign verify', async function(){
		var s = await SEA.sign({hello: 'world'}, a);
		expect(s.slice(0,4)).to.be('SEA{');
		expect(SEA.Buffer.from(JSON.parse(s.slice(3)).s, 'base64').length).to.be(96);
		expect((await SEA.verify(s, a.pub)).hello).to.be('world');
		expect((await SEA.verify(s, a)).hello).to.be('world');
		expect(await SEA.sign(s, a)).to.be(s); // already signed
		var raw = await SEA.sign('hi', a, null, {raw: 1});
		expect(await SEA.verify(raw, a.pub)).to.be('hi');
	});

	it('legacy P-256 still works', async function(){
		var s = await SEA.sign('legacy', old);
		expect(JSON.parse(s.slice(3)).s.length).to.be(88);
		expect(await SEA.verify(s, old.pub)).to.be('legacy');
		var x = await SEA.secret((await SEA.pair(null, {curve: 'P-256'})).epub, old);
		expect(x.length).to.be(43);
	});

	it('cross verify fails', async function(){
		var s384 = await SEA.sign('x', a), s256 = await SEA.sign('x', old);
		expect(await SEA.verify(s384, b.pub)).to.be(undefined);
		expect(await SEA.verify(s384, old.pub)).to.be(undefined);
		expect(await SEA.verify(s256, a.pub)).to.be(undefined);
		var t = JSON.parse(s384.slice(3)); t.m = 'y';
		expect(await SEA.verify('SEA'+JSON.stringify(t), a.pub)).to.be(undefined);
	});

	it('secret', async function(){
		var ab = await SEA.secret(b.epub, a), ba = await SEA.secret({epub: a.epub}, b);
		expect(ab.length).to.be(43);
		expect(ab).to.be(ba);
		var enc = await SEA.encrypt('shh', ab);
		expect(await SEA.decrypt(enc, ba)).to.be('shh');
		expect(await SEA.secret(old.epub, a)).to.be(undefined);
		expect(SEA.err).to.contain('Mixed curve');
		expect(await SEA.secret(a.epub, old)).to.be(undefined);
	});

	it('certify', async function(){
		var cert = await SEA.certify(b.pub, {'*': 'inbox'}, a);
		expect((await SEA.verify(cert, a.pub))['c']).to.be(b.pub);
	});

	it('user create auth put get', function(done){
		var gun = Gun({file: 'radatapq', multicast: false, axe: false}), user = gun.user();
		user.create('pq384', 'password1234', function(ack){
			expect(ack.err).to.not.be.ok();
			expect(SEA.pq.p384(ack.pub)).to.be(true);
			user.leave();
			user.auth('pq384', 'password1234', function(ack){
				expect(ack.err).to.not.be.ok();
				var pub = user.is.pub;
				expect(pub.split('.')[0].length).to.be(64);
				user.get('hello').put('world', function(ack){
					expect(ack.err).to.not.be.ok();
					gun.get('~'+pub).get('hello').once(function(v){
						expect(v).to.be('world');
						user.leave();
						gun.get('~'+pub).get('hello').put('forged', function(ack){ // not signed by pub
							expect(ack.err).to.be.ok();
							done();
						});
					});
				});
			});
		});
	});

	after(function(){ try{ require('../../lib/fsrm')('radatapq') }catch(e){} });
});
