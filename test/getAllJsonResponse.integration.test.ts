import { ethers } from 'ethers';
import { PrimusNetwork } from '../src/index';
import { SubmitTaskReturnParams } from '../src/types/index';
import { matchAttestedHash } from './helpers/matchAttestedHash';
import dotenv from 'dotenv';

describe('getAllJsonResponse integration', () => {
  const chainId = 84532;
  const rpcUrl = 'https://sepolia.base.org';
  dotenv.config();
  const skip = () => !process.env.PRIVATE_KEY;
  let network: PrimusNetwork;
  let address: string;

  beforeAll(async () => {
    if (skip()) return;
    network = new PrimusNetwork();
    const provider = new ethers.providers.JsonRpcProvider(rpcUrl);
    const wallet = new ethers.Wallet(process.env.PRIVATE_KEY!, provider);
    address = wallet.address;
    await network.init(wallet, chainId, 'native');
  });

  it('json: ESPN scoreboard SHA256_EX', async () => {
    if (skip()) return;
    const requests = [
      {
        url: 'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard?dates=20261210',
        method: 'GET',
        header: {},
        body: '',
      },
    ];
    const keyName = 'scoreboard';
    const parsePath = '$.events';
    const responseResolves = [[{ keyName, parseType: 'json', parsePath, op: 'SHA256_EX' }]];

    const submitResult = await network.submitTask({ address }) as SubmitTaskReturnParams;
    const attestationList = await network.attest(
      {
        address,
        ...submitResult,
        requests,
        responseResolves,
        getAllJsonResponse: 'true',
      },
      10 * 60 * 1000
    );
    const taskId = submitResult.taskId;

    expect(Array.isArray(network.getAllJsonResponse(taskId))).toBe(true);
    expect(network.getAllJsonResponse(taskId)!.length).toBe(requests.length);
    expect(network.getPlainResponse(taskId, 0, parsePath)).toBeTruthy();
    expect(matchAttestedHash({
      raw: network.getPlainResponse(taskId, 0, parsePath, { raw: true }),
      attestationData: attestationList[0].attestation.data,
      keyName,
    })).toBe(true);
  }, 10 * 60 * 1000);

  it('html: federalreserve SHA256_EX', async () => {
    if (skip()) return;
    const requests = [
      {
        url: 'https://www.federalreserve.gov/monetarypolicy/openmarket.htm',
        method: 'GET',
        header: {},
        body: '',
      },
    ];
    const yearKeyName = 'year';
    const dataKeyName = 'data';
    const yearXPath = '//*[@id="content"]/div[2]/div/h4[2]';
    const dataXPath = '/html/body/div[4]/div[2]/div[1]/div[1]/table/tbody';
    const responseResolves = [[
      { keyName: yearKeyName, parseType: 'html', parsePath: yearXPath, op: 'SHA256_EX' },
      { keyName: dataKeyName, parseType: 'html', parsePath: dataXPath, op: 'SHA256_EX' },
    ]];

    const submitResult = await network.submitTask({ address }) as SubmitTaskReturnParams;
    const attestationList = await network.attest(
      {
        address,
        ...submitResult,
        requests,
        responseResolves,
        getAllJsonResponse: 'true',
      },
      10 * 60 * 1000
    );
    const taskId = submitResult.taskId;

    expect(Array.isArray(network.getAllJsonResponse(taskId))).toBe(true);
    expect(matchAttestedHash({
      raw: network.getPlainResponse(taskId, 0, yearXPath, { raw: true }),
      attestationData: attestationList[0].attestation.data,
      keyName: yearKeyName,
    })).toBe(true);
    expect(matchAttestedHash({
      raw: network.getPlainResponse(taskId, 0, dataXPath, { raw: true }),
      attestationData: attestationList[0].attestation.data,
      keyName: dataKeyName,
    })).toBe(true);
  }, 10 * 60 * 1000);
});
