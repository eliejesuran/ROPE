const { clientKey } = require('../services/clientKey');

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
