import { Attestation, AttNetworkRequest, AttNetworkResponseResolve } from './types/index'
// const { ethers } = require("ethers");
import { ethers } from "ethers";
import { PublicKey } from "@solana/web3.js";
import { JSDOM } from "jsdom";
import { JSONPath } from "jsonpath-plus";

export function isValidNumericString(value: string) {
  const regex = /^[0-9]*$/;
  return typeof value === 'string' && regex.test(value);
}
export function isValidLetterString(value: string) {
  const regex = /^[A-Za-z]+$/;
  return typeof value === 'string' && regex.test(value);
}

export function isValidNumberString(value: string) {
  const regex = /^(0\.(0*[1-9]\d{0,5})|[1-9]\d*(\.\d{1,6})?)$/;
  return typeof value === 'string' && regex.test(value);
}

export function isValidTimestampString(value: string) {
  // Check if the value is of string type  
  if (typeof value !== 'string') {
    return false;
  }

  // Attempt to parse the string into a number  
  const timestamp = Number(value);

  // Check if the parsed number is finite (not NaN or Infinity)  
  if (!Number.isFinite(timestamp)) {
    return false;
  }

  // Check if the number is within a reasonable timestamp range (optional but recommended)  
  // JavaScript timestamps are typically milliseconds since 1970-01-01T00:00:00.000Z  
  // Minimum value is -62135596800000 (milliseconds since 1601-01-01T00:00:00.000Z, but many environments do not support such early times)  
  // Maximum value is Number.MAX_SAFE_INTEGER (2^53 - 1, approximately 9007199254740991 milliseconds, corresponding to the year 275760)  
  // Note: JavaScript Date objects can handle timestamps beyond this range, but may lose precision  
  const MIN_TIMESTAMP = -62135596800000; // Can be adjusted as needed  
  const MAX_TIMESTAMP = Number.MAX_SAFE_INTEGER;

  return timestamp >= MIN_TIMESTAMP && timestamp <= MAX_TIMESTAMP;
}

export function getInstanceProperties(instance: any) {
  const properties: any = {};
  Object.keys(instance).forEach(key => {
    // Only copy the attributes, not the methods
    if (typeof instance[key] !== 'function') {
      properties[key] = instance[key];
    }
  });
  return properties;
}

export function encodeSolanaAttestation(att: Attestation) {
  const encodedData = ethers.utils.solidityPack(
    ["bytes32", "bytes32", "bytes32", "string", "string", "uint64", "string"],
    [solanaAddressToBytes32(att.recipient), encodeRequest(att.request), encodeResponse(att.responseResolve),
    att.data, att.attConditions, att.timestamp, att.additionParams]
  );
  return ethers.utils.keccak256(encodedData);
}

export function encodeAttestation(att: Attestation) {
  if (isSolanaAddress(att.recipient)) {
    return encodeSolanaAttestation(att);
  } else {
    const encodedData = ethers.utils.solidityPack(
      ["address", "bytes32", "bytes32", "string", "string", "uint64", "string"],
      [att.recipient, encodeRequest(att.request), encodeResponse(att.responseResolve),
      att.data, att.attConditions, att.timestamp, att.additionParams]
    );
    return ethers.utils.keccak256(encodedData);
  }
}
export function encodeRequest(request: AttNetworkRequest) {
  const encodedData = ethers.utils.solidityPack(
    ["string", "string", "string", "string"],
    [request.url, request.header, request.method, request.body]
  );
  return ethers.utils.keccak256(encodedData);
}
export function encodeResponse(reponse: AttNetworkResponseResolve[]) {
  let encodeData = "0x";
  for (let i = 0; i < reponse.length; i++) {
    encodeData = ethers.utils.solidityPack(
      ["bytes", "string", "string", "string"],
      [encodeData, reponse[i].keyName, reponse[i].parseType, reponse[i].parsePath]
    );
  }
  return ethers.utils.keccak256(encodeData);
}

export async function sendRequest(url: string, options?: RequestInit): Promise<any> {
  try {
    const response = await fetch(url, options);
    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    console.error('Request failed:', error);
    throw error;
  }
}

export function isSolanaAddress(address: string) {
  try {
    const pk = new PublicKey(address);
    return PublicKey.isOnCurve(pk);
  } catch (e) {
    return false;
  }
}

function solanaAddressToBytes32(address: string) {
  const pubkey = new PublicKey(address);
  const bytes = pubkey.toBytes();
  return '0x' + Buffer.from(bytes).toString('hex');
}




export function isIpad() {
  const userAgent = navigator.userAgent.toLowerCase();
  const isTabletSize = window.innerWidth > 768 && window.innerWidth < 1366;

  return (
    /ipad/.test(userAgent) ||
    (navigator.platform === 'MacIntel' &&
      navigator.maxTouchPoints > 0 &&
      isTabletSize)
  );
};
export function isAndroid() {
  return navigator.userAgent.toLocaleLowerCase().includes("android")
}

export function isIos() {
  return navigator.userAgent.toLocaleLowerCase().includes("iphone") || isIpad();
}

export function getPlatformDevice() {
  let platformDevice = "pc";
  if (isAndroid()) {
    platformDevice = "android";
  } else if (isIos()) {
    platformDevice = "ios";
  }
  return platformDevice
}

export function findFastestWs(
  urls: string[],
  timeoutMs = 5000,
  path: '/algorithm' | '/algorithm-proxy' | '/algoproxy' = '/algoproxy'
): Promise<string> {
  if (!urls?.length) return Promise.reject(new Error('No WebSocket endpoints'));

  return new Promise((resolve, reject) => {
    let settled = false;
    let remaining = urls.length;
    const sockets: WebSocket[] = [];

    const finish = (result: string | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          // A failed probe must not prevent cleanup of the others.
        }
      }
      if (result instanceof Error) reject(result);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      finish(new Error('Timeout: No WebSocket connection established'));
    }, timeoutMs);

    // Even a single endpoint must open before passing it to the attestation backend.
    for (const url of urls) {
      let failed = false;
      const fail = () => {
        // A failed handshake can emit both error and close.
        if (settled || failed) return;
        failed = true;
        if (--remaining === 0) finish(new Error('All WebSocket connections failed'));
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(`wss://${url}${path}`);
      } catch {
        fail();
        continue;
      }
      sockets.push(ws);
      ws.onopen = () => {
        if (!failed) finish(url);
      };
      ws.onerror = fail;
      ws.onclose = fail;
    }
  });
}

export function parseTxEvent(abi: any, receipt: any, eventName: string) {
  const iface = new ethers.utils.Interface(abi);
  for (const log of receipt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed.name === eventName) {
        return parsed.args;
      }
    } catch {
    }
  }
  return null;
}

export function resultToObject(result: any) {
  const obj: any = {};
  for (const key of Object.keys(result)) {
    if (isNaN(Number(key))) {
      obj[key] = result[key];
    }
  }
  return obj;
}

export function resultToObject2(result: any): any {
  if (result == null || typeof result !== "object") {
    return result;
  }
  const obj: any = {};
  for (const key of Object.keys(result)) {
    if (isNaN(Number(key))) {
      const value = result[key];
      obj[key] = resultToObject(value);
    }
  }
  return obj;
}
export const hasErrorFlagFn = (curErrorArr: string[], targetErrorStrArr: string[]) => {
  return curErrorArr.some((curErrorStr: string) => {
    let f = targetErrorStrArr.some(targetErrorStr => curErrorStr.toLowerCase().includes(targetErrorStr.toLowerCase()))
    return f
  })
}
export const getErrArrFn = (error: any) => {
  const errorMsg1 = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : typeof (error as any).message === 'string'
        ? (error as any).message
        : JSON.stringify(error);
  const errorMsg2 = typeof error === 'object' ? JSON.stringify(error) : error?.toString();
  const curErrorStrArr = [errorMsg1, errorMsg2]
  return curErrorStrArr
}

export const formatErrFn = (error: any) => {
  let formatError = error
  const curErrorStrArr = getErrArrFn(error)

  const userRejectErrStrArr = ['user rejected', 'approval denied']
  const isUserRejected = hasErrorFlagFn(curErrorStrArr, userRejectErrStrArr)
  if (error?.code === 'ACTION_REJECTED' || isUserRejected) {
    formatError = 'user rejected transaction'
  }

  const insufficientBalanceErrStrArr = ['insufficient balance', 'INSUFFICIENT_FUNDS', 'The caller does not have enough funds for value transfer.', 'insufficient lamports', 'Attempt to debit an account but found no record of a prior credit'] // 'unpredictable_gas_limit'
  const isInsufficientBalance = hasErrorFlagFn(curErrorStrArr, insufficientBalanceErrStrArr)
  if (isInsufficientBalance) {
    formatError = 'insufficient balance'
  }

  const noWithdrawTaskErrStrArr = ['No task fee can be withdrawn']
  const noWithdrawTask = hasErrorFlagFn(curErrorStrArr, noWithdrawTaskErrStrArr)
  if (noWithdrawTask) {
    formatError = 'Nothing to refund'
  }

  return formatError
}

export function parseHtmlByXPath(html: string, xpath: string): string | null {
  if (typeof html !== "string" || typeof xpath !== "string") {
    return null;
  }

  const dom = new JSDOM(html);
  const { document } = dom.window;
  const result = document.evaluate(
    xpath,
    document,
    null,
    dom.window.XPathResult.ANY_TYPE,
    null
  );

  if (result.resultType === dom.window.XPathResult.STRING_TYPE) {
    const value = result.stringValue.trim();
    return value.length > 0 ? value : null;
  }

  if (result.resultType === dom.window.XPathResult.NUMBER_TYPE) {
    return Number.isFinite(result.numberValue) ? String(result.numberValue) : null;
  }

  if (result.resultType === dom.window.XPathResult.BOOLEAN_TYPE) {
    return String(result.booleanValue);
  }

  const node = result.iterateNext();
  if (!node) {
    return null;
  }

  if (node.nodeType === dom.window.Node.ATTRIBUTE_NODE) {
    const value = (node as Attr).value?.trim();
    return value && value.length > 0 ? value : null;
  }

  const text = node.textContent?.trim();
  return text && text.length > 0 ? text : null;
}

export const normalizeLineEndings = (value: string, source: string): string => {
  if (source.includes("\r\n")) {
    return value;
  }
  return value.replace(/\n/g, "\r\n");
};

export const getRawHtmlByXPath = (html: string, xpath: string): string | null => {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const { document } = dom.window;
  const result = document.evaluate(
    xpath,
    document,
    null,
    dom.window.XPathResult.ANY_TYPE,
    null
  );
  const node = result.iterateNext();
  if (!node) {
    return null;
  }
  if (node.nodeType === dom.window.Node.ATTRIBUTE_NODE) {
    return (node as Attr).value ?? null;
  }

  const location = dom.nodeLocation(node as Node);
  if (location?.startOffset != null && location?.endOffset != null) {
    const raw = html.slice(location.startOffset, location.endOffset);
    return normalizeLineEndings(raw, html);
  }

  if ((node as Element).outerHTML) {
    return (node as Element).outerHTML;
  }
  return node.textContent ?? null;
};

/**
 * Parse JSON by JSONPath and return the value at the specified path
 * Uses jsonpath-plus library for robust JSONPath support
 * Supports full JSONPath specification including:
 * - $.key - root object property
 * - $.key1.key2 - nested properties
 * - $[0] - array index
 * - $.key[0] - array element in object property
 * - $[0].key - object property in array element
 * - $[*] - wildcard matching
 * - $..key - recursive descent
 * - And more JSONPath features
 * 
 * @param json - JSON string or object
 * @param jsonPath - JSONPath expression (e.g., "$.data.result")
 * @returns The value at the JSONPath, or null if not found
 */
export function parseJsonByJsonPath(json: string | object, jsonPath: string): string | null {
  if (!jsonPath) {
    return null;
  }

  let jsonObj: any;
  try {
    if (typeof json === 'string') {
      jsonObj = JSON.parse(json);
    } else {
      jsonObj = json;
    }
  } catch (error) {
    return null;
  }

  try {
    // Use jsonpath-plus to query the JSON object
    // resultType: 'value' returns the actual values
    const results = JSONPath({ path: jsonPath, json: jsonObj, resultType: 'value' });
    
    // If no results found, return null
    if (!results || results.length === 0) {
      return null;
    }
    
    // If multiple results, return the first one
    // (or you could return all results as JSON array if needed)
    const result = results[0];
    
    // Convert result to string if it's not null/undefined
    if (result === null || result === undefined) {
      return null;
    }
    
    if (typeof result === 'string') {
      return result;
    }
    
    // For objects and arrays, return JSON string
    return JSON.stringify(result);
  } catch (error) {
    // If JSONPath parsing fails, return null
    return null;
  }
}


export const sha256 = async (message: string): Promise<string> => {
  const data = new TextEncoder().encode(message);
  const hashBuffer = await (globalThis.crypto?.subtle
    ? globalThis.crypto.subtle.digest("SHA-256", data)
    : require("crypto").webcrypto.subtle.digest("SHA-256", data));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
};