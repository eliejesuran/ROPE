// Adresse d'un client, pour les limites de requêtes. En IPv6, un abonné reçoit un
// bloc /64 entier : compter par adresse lui donnerait des essais sans fin.
const net = require('net');

function clientKey(req) {
  const ip = (req.ip || '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.split('%')[0].split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const groups = tail === undefined ? start
    : [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

module.exports = { clientKey };
