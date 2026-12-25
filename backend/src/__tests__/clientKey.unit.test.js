const { clientKey, sessionKey } = require('../services/clientKey');
const { signToken } = require('../services/session');

const key = (ip) => clientKey({ ip });

describe('clientKey', () => {
  it('IPv4 : l\'adresse, même écrite en IPv6', () => {
    expect(key('192.0.2.7')).toBe('192.0.2.7');
    expect(key('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(key(undefined)).toBe('');
  });

  it('IPv6 : le bloc de l\'abonné', () => {
    expect(key('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(key('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(key('2001:0db8::9')).toBe(key('2001:db8:0:0:ffff::1'));
    expect(key('2001:db8:1:3::9')).not.toBe(key('2001:db8:1:2::9'));
    expect(key('::1')).toBe('0:0:0:0::/64');
  });
});

describe('sessionKey', () => {
  const of = (token, ip = '192.0.2.7') =>
    sessionKey({ ip, headers: token ? { authorization: `Bearer ${token}` } : {} });

  it('deux comptes derrière la même adresse ne se gênent pas', () => {
    expect(of(signToken('ana', 0))).not.toBe(of(signToken('bob', 0)));
    expect(of(signToken('ana', 0))).toBe(of(signToken('ana', 0), '198.51.100.4'));
  });

  it('un ancien jeton a son propre compteur', () => {
    expect(of(signToken('ana', 0))).not.toBe(of(signToken('ana', 1)));
  });

  it('sans jeton, ou avec un faux : l\'adresse', () => {
    expect(of(null)).toBe('192.0.2.7');
    expect(of('faux')).toBe('192.0.2.7');
    expect(sessionKey({ ip: '192.0.2.7', headers: { authorization: 'Bearer' } })).toBe('192.0.2.7');
  });
});
