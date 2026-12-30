import { BlockList, isIPv4 } from 'node:net';

const blocked = new BlockList();
blocked.addSubnet('0.0.0.0', 8);
blocked.addSubnet('10.0.0.0', 8);
blocked.addSubnet('100.64.0.0', 10);
blocked.addSubnet('127.0.0.0', 8);
blocked.addAddress('168.63.129.16'); // Azure platform services
blocked.addSubnet('169.254.0.0', 16);
blocked.addSubnet('172.16.0.0', 12);
blocked.addSubnet('192.0.0.0', 24);
blocked.addSubnet('192.0.2.0', 24);
blocked.addSubnet('192.88.99.0', 24);
blocked.addSubnet('192.168.0.0', 16);
blocked.addSubnet('198.18.0.0', 15);
blocked.addSubnet('198.51.100.0', 24);
blocked.addSubnet('203.0.113.0', 24);
blocked.addSubnet('224.0.0.0', 3);

export function publicIPv4(address: string) {
  return isIPv4(address) && !blocked.check(address);
}
