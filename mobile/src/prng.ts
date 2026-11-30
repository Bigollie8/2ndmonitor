// tweetnacl looks for `crypto.getRandomValues` or Node's crypto; React Native
// has neither by default. Give it the platform's secure RNG via expo-crypto.
import { getRandomBytes } from 'expo-crypto';
import nacl from 'tweetnacl';

nacl.setPRNG((out, n) => {
  const bytes = getRandomBytes(n);
  for (let i = 0; i < n; i++) out[i] = bytes[i]!;
});
