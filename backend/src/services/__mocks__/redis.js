// Redis en mémoire pour les tests : jest.mock('../services/redis')
const counters = new Map();

const client = {
  incr: async () => 1,      // limite des codes SMS : les tests se reconnectent sans cesse
  incrBy: async (key, n) => {
    counters.set(key, (counters.get(key) ?? 0) + n);
    return counters.get(key);
  },
  expire: async () => 1,
};

module.exports = { getRedis: () => client, initRedis: async () => client };
