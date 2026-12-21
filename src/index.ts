import { ethers } from 'ethers';
import { SUPPORTEDCHAINIDS, SUPPORTEDCHAINIDSMAP, ONEMINUTE, resolvePrimTokenAddress, isBaseBuilderCodeChainId } from "./config/constants";
import { BASE_BUILDER_CODES } from './config/builderCodes';
import { ENV } from './config/env';
import { algorithmPath, assemblyParams } from './assembly_params';
import { init, getAttestation, getAttestationResult, AlgorithmBackend } from "./primus_zk";
import { runNative } from './nativeProcess';
import { NodeContract } from "./classes/NodeContract";
import { TaskContract } from "./classes/TaskContract";
import { findFastestWs, resultToObject, formatErrFn, getRawHtmlByXPath, parseJsonByJsonPath } from "./utils";
import { withBuilderCodeProvider } from './utils/withBuilderCodeProvider';
import { withBuilderCodeSigner } from './utils/withBuilderCodeSigner';
import { TaskStatus, TaskResult, SubmitTaskReturnParams, AttestAfterSubmitTaskParams, TokenSymbol, RawAttestationResultList, PrimaryAttestationParams } from './types/index'
import { SDK_VERSION } from './version';
import { ZkAttestationError } from './classes/Error';
import { ALGO_ERR_NORMALIZE_TO_50000, AttestationErrorCode } from './config/error';
import { eventReport } from './utils/utils';
import type { ClientType, EventReportRawData } from './api/index.d';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const packageJson = require('../package.json') as { name: string; version: string };

function buildEventReportCode(code: string, subCode: unknown): string {
  if (subCode === undefined || subCode === null || subCode === '') {
    return code;
  }
  return `${code}:${String(subCode)}`;
}

const EVENT_REPORT_SKIP_FAILED_CODES = new Set(['00003', '00004', '00005']);

class PrimusNetwork {
  private provider!: ethers.providers.Web3Provider | ethers.providers.JsonRpcProvider | ethers.providers.JsonRpcSigner;
  public supportedChainIds = SUPPORTEDCHAINIDS;
  private chainId!: number;
  // private _zktls: Zktls | undefined;
  private _taskContract: TaskContract | undefined;
  private _nodeContract: NodeContract | undefined;
  private _extendedData: Record<string, any> = {};
  private _allJsonResponse: Record<string, any> = {};
  private _allPrivateData: Record<string, any> = {};
  private _allResponseResolves: Record<string, any> = {};
  private _isAttesting: boolean = false;
  private _isolatedNative?: { algorithmVersion?: string };
  private _appName: string = '';

  private wrapProviderForBuilderCodes(provider: unknown, chainId: number): unknown {
    if (!isBaseBuilderCodeChainId(chainId) || BASE_BUILDER_CODES.length === 0) {
      return provider;
    }

    if (provider instanceof ethers.providers.JsonRpcProvider) {
      return provider;
    }

    if (provider instanceof ethers.providers.BaseProvider) {
      return provider;
    }

    if (
      provider &&
      typeof provider === 'object' &&
      '_isSigner' in provider &&
      (provider as { _isSigner?: boolean })._isSigner
    ) {
      return withBuilderCodeSigner(provider as ethers.Signer, chainId, BASE_BUILDER_CODES);
    }

    return withBuilderCodeProvider(provider as object, chainId, [...BASE_BUILDER_CODES]);
  }

  private shouldReportEvent(): boolean {
    if (ENV !== 'production') {
      return true;
    }
    if (this.chainId === undefined) {
      return false;
    }
    const chainInfo = SUPPORTEDCHAINIDSMAP[this.chainId as keyof typeof SUPPORTEDCHAINIDSMAP];
    if (!chainInfo) {
      return false;
    }
    return !(chainInfo as { isTestnet?: boolean }).isTestnet;
  }

  private async reportEventIfNeeded(rawDataObj: EventReportRawData): Promise<void> {
    if (!this.shouldReportEvent()) {
      return;
    }
    if (rawDataObj.status === 'FAILED') {
      const reportCode = rawDataObj.detail?.code;
      const baseCode = reportCode ? reportCode.split(':')[0] : undefined;
      if (baseCode && EVENT_REPORT_SKIP_FAILED_CODES.has(baseCode)) {
        return;
      }
    }
    console.log('reportEventIfNeeded', JSON.stringify(rawDataObj));
    await eventReport(rawDataObj);
  }

  async init(
    provider: any,
    chainId: number,
    mode: AlgorithmBackend | 'native-isolated' = 'auto',
    name: string = '',
    options: { algorithmVersion?: string } = {}
  ) {
    return new Promise(async (resolve, reject) => {
      try {
        if (!this.supportedChainIds.includes(chainId as number)) {
          return reject('chainId is not supported')
        }

        const effectiveProvider = this.wrapProviderForBuilderCodes(provider, chainId);

        let formatProvider;
        let signer;

        if (effectiveProvider instanceof ethers.providers.JsonRpcProvider) {
          formatProvider = effectiveProvider;
        } else {
          if ((effectiveProvider as { _isSigner?: boolean })?._isSigner) {
            formatProvider = (effectiveProvider as { provider: ethers.providers.Provider }).provider;
            signer = effectiveProvider;
          } else {
            formatProvider = new ethers.providers.Web3Provider(
              effectiveProvider as ethers.providers.ExternalProvider
            );
            signer = formatProvider.getSigner();
          }
        }

        const network = await formatProvider.getNetwork();
        const providerChainId = network.chainId;
        // console.log('init provider', provider, network)
        // console.log('init providerChainId', providerChainId, chainId)
        if (providerChainId !== chainId) {
          return reject(`Please connect to the chain with ID ${chainId} first.`)
        }

        this.provider = (signer ?? formatProvider) as typeof this.provider;
        this.chainId = chainId;
        // console.log('init chainId', this.chainId);
        if (mode === 'native-isolated') {
          // Check addon availability before the caller submits a paid task.
          const isolated = { algorithmVersion: options.algorithmVersion };
          await runNative({ ...isolated, timeout: 10000 });
          this._isolatedNative = isolated;
        } else {
          await init(mode, options);
          this._isolatedNative = undefined;
        }
        const activeChainInfo = SUPPORTEDCHAINIDSMAP[chainId as keyof typeof SUPPORTEDCHAINIDSMAP]
        this._taskContract = new TaskContract(this.provider, activeChainInfo.taskContractAddress);
        this._nodeContract = new NodeContract(this.provider, activeChainInfo.nodeContractAddress);
        this._appName = name;
        // console.log('init _nodeContract', this._nodeContract);
        return resolve(true);
      } catch (error) {
        return reject(error);
      }
    });
  }

  async submitTask(attestParams: PrimaryAttestationParams) {
    const { address, tokenSymbol } = attestParams;
    return new Promise(async (resolve, reject) => {
      try {
        const submitTaskParams = {
          templateId: '',
          address,
          attestorCount: 1,
          tokenSymbol
        }
        const submitTaskRes = await this._submitTask(submitTaskParams)
        // console.log('submitTask done', submitTaskRes)
        return resolve(submitTaskRes)
      } catch (error) {
        let formatErr = formatErrFn(error);
        return reject(formatErr);
      }
    })
  }

  private async _submitTask(submitTaskParams: PrimaryAttestationParams): Promise<SubmitTaskReturnParams> {
    // const { templateId, address, attestorCount = 1 } = submitTaskParams
    const { address, tokenSymbol: tokenSymbolArg } = submitTaskParams
    const attestorCount = 1
    return new Promise(async (resolve, reject) => {
      try {
        if (tokenSymbolArg !== undefined && tokenSymbolArg !== TokenSymbol.ETH && tokenSymbolArg !== TokenSymbol.PRIM) {
          throw new Error('tokenSymbol must be TokenSymbol.ETH (0) or TokenSymbol.PRIM (1) when provided.');
        }

        const tokenSymbol = tokenSymbolArg ?? TokenSymbol.ETH;
        const effectiveTokenAddress = tokenSymbol === TokenSymbol.PRIM ? resolvePrimTokenAddress(this.chainId) : undefined;

        if (tokenSymbol === TokenSymbol.PRIM && !effectiveTokenAddress) {
          throw new Error(
            `PRIM token contract address is not configured for chainId ${this.chainId}. Add DEFAULT_PRIM_TOKEN_ADDRESS_BY_CHAIN_ID.`
          );
        }

        const taskRes = await this._taskContract?.submitTask({
          address,
          templateId: '',
          attestorCount,
          tokenSymbol,
          tokenAddress: effectiveTokenAddress
        })
        const taskTxHash = taskRes?.transactionHash as string;
        const taskTxData = TaskContract.parseTxEvent(taskRes, 'SubmitTask')
        const { taskId, attestors } = taskTxData as any
        const taskMetaInfo = {
          taskId,
          taskTxHash,
          taskAttestors: attestors
        }
        return resolve(taskMetaInfo)
      } catch (error) {
        return reject(error);
      }
    })
  }

  /**
   * Process attestation for a single attestor
   * @param api - The API URL of the attestor
   * @param attestationParams - Assembled attestation parameters
   * @param responseIds - Response IDs array (used when getAllJsonResponse is true)
   * @param timeout - Timeout duration
   * @param taskId - Task ID (for storing extended data)
   * @param taskTxHash - Task transaction hash (for event reporting)
   * @param responseResolves - Same as attest() `attestParams.responseResolves` (for getPlainResponse)
   * @param extra - Optional key-value pairs merged into the report payload `ext` (SDK fields still win on key collision)
   * @returns Returns the attestation result object
   * @throws ZkAttestationError Throws error when attestation fails
   */
  private async _processSingleAttestation(
    api: string,
    attestationParams: any,
    responseIds: string[],
    timeout: number,
    taskId: string,
    taskTxHash: string,
    responseResolves: AttestAfterSubmitTaskParams['responseResolves'],
    extra?: Record<string, any>
  // @ts-ignore TS2366: All code paths throw or return, but TypeScript cannot infer this
  ): Promise<{
    encodedDataObj: any;
    extendedData?: string;
    allJsonResponse?: any[];
    responseIds?: string[];
    attestationParams: any;
  }> {
    const userAddress = attestationParams?.user?.address;
    const appId = this._appName ? this._appName : userAddress;
    const eventReportBaseParams = {
      source: "",
      clientType: packageJson.name as ClientType,
      appId,
      templateId: "",
      address: attestationParams.address,
      ext: {
        ...(extra ?? {}),
        taskTxHash,
        attestor: api,
        chainId: this.chainId
      }
    }
    try { 
      const submitStartTime = Date.now();
      const isolated = this._isolatedNative
        ? await runNative({ ...this._isolatedNative, params: attestationParams, timeout })
        : undefined;
      const getAttestationRes = isolated ? isolated.start : await getAttestation(attestationParams);
      // console.log('getAttestation:', getAttestationRes);
      if (getAttestationRes.retcode !== "0") {
        const errorCode: AttestationErrorCode = getAttestationRes.retcode === '2' ? '00001' : '00000';
        await this.reportEventIfNeeded({
          ...eventReportBaseParams,
          status: "FAILED",
          detail: {
            code: errorCode,
            desc: ""
          },
          ext: {
            ...eventReportBaseParams.ext,
            getAttestationRes: JSON.stringify(getAttestationRes)
          }
        })
        throw new ZkAttestationError(errorCode)
      }
      const res: any = isolated ? isolated.result : await getAttestationResult(timeout);
      // console.log('getAttestationResult:', JSON.stringify(res));
      const submitEndTime = Date.now();
      const submitTime = submitEndTime - submitStartTime;
      console.log('----------Attest algorithm duration:', submitTime);
      // console.log('getAttestationResult:', res);
      const { retcode, content, details } = res
      if (retcode === '0') {
        const { balanceGreaterThanBaseValue, signature, encodedData, extraData, extendedData, allJsonResponse, privateData } = content
        if (balanceGreaterThanBaseValue === 'true' && signature) {
          const encodedDataObj = JSON.parse(encodedData);
          encodedDataObj.attestation = JSON.parse(encodedDataObj.attestation);
          encodedDataObj.attestationTime = submitTime;
          encodedDataObj.attestorUrl = api;
          
          const result: any = {
            encodedDataObj,
            attestationParams
          };

          if (attestationParams.specialTask) {
            this._extendedData[taskId] = extendedData;
            result.extendedData = extendedData;
          }
          if (attestationParams.getAllJsonResponse === "true") {
            const allJsonResponseData = responseIds.map((id, i) => ({ id, content: allJsonResponse[i] }));
            this._allJsonResponse[taskId] = allJsonResponseData;
            result.allJsonResponse = allJsonResponseData;
            result.responseIds = responseIds;
          }
          this._allPrivateData[taskId] = privateData;
          this._allResponseResolves[taskId] = responseResolves;
          await this.reportEventIfNeeded({
            ...eventReportBaseParams,
            status: "SUCCESS",
            ext: {
              ...eventReportBaseParams.ext,
              reportTxHash: result?.encodedDataObj?.reportTxHash
            }
          })
          return result;
        } else if (!signature || balanceGreaterThanBaseValue === 'false') {
          let errorCode;
          if (
            extraData &&
            JSON.parse(extraData) &&
            ['-500', '-10100', '-10101', '-10102', '-10103', '-10104', '-10105', '-10106', '-10107', '-10108', '-10109', '-10110', '-10111'].includes(
              JSON.parse(extraData).errorCode + ''
            )
          ) {
            errorCode = JSON.parse(extraData).errorCode + '';
          } else {
            errorCode = '00104';
          }
          await this.reportEventIfNeeded({
            ...eventReportBaseParams,
            status: "FAILED",
            detail: {
              code: errorCode,
              desc: ""
            },
            ext: {
              ...eventReportBaseParams.ext,
              getAttestationResultRes: JSON.stringify(res)
            }
          })
          throw new ZkAttestationError(errorCode as AttestationErrorCode, '', res)
        }
      } else if (retcode === '2') {
        // The offline phase can report a disconnect while the overall code is still zero.
        const primary = details?.errlog;
        const offline = details?.offline?.errlog;
        const interrupted = (!primary?.code || primary.code === '0') && String(offline?.code) === '10003';
        const { code: rawCode, desc: detailsDesc } = (interrupted ? offline : primary) ?? {};
        const rawNum = rawCode != null && rawCode !== '' ? Number(rawCode) : NaN;
        const mapped50000Sub = ALGO_ERR_NORMALIZE_TO_50000[rawNum];
        let resolvedCode =
          rawCode != null && String(rawCode).trim() !== '' ? String(rawCode) : '99999:001';
        let resolvedSubCode: string | undefined;
        if (mapped50000Sub !== undefined) {
          resolvedCode = `50000:${mapped50000Sub}`;
        } else if (rawNum === 30001) {
          resolvedSubCode =
            typeof detailsDesc === 'string' ? detailsDesc.match(/\b\d{3}\b/)?.[0] : undefined;
        }

        const reportCode = buildEventReportCode(resolvedCode, resolvedSubCode);
        await this.reportEventIfNeeded({
          ...eventReportBaseParams,
          status: 'FAILED',
          detail: {
            code: reportCode,
            desc: '',
          },
          ext: {
            ...eventReportBaseParams.ext,
            getAttestationResultRes: JSON.stringify(res)
          }
        });
        throw new ZkAttestationError(
          resolvedCode as AttestationErrorCode,
          '',
          res,
          resolvedSubCode
        );
      }
    } catch (e:any) {
      if (e?.code === 'timeout') {
        await this.reportEventIfNeeded({
          ...eventReportBaseParams,
          status: "FAILED",
          detail: {
            code: '00002',
            desc: ""
          },
          ext: {
            ...eventReportBaseParams.ext,
            getAttestationResultRes: JSON.stringify(e?.data)
          }
        })
        throw new ZkAttestationError('00002', '', e?.data)
      } else {
        throw e;
      }
    }
  }

  private _validateAttestationParams(attestParams: AttestAfterSubmitTaskParams, timeout: number): void {
    // Validate attestParams exists
    if (!attestParams) {
      throw new ZkAttestationError('00005', 'Missing attestParams parameter')
    }

    // Validate taskId
    if (!attestParams.taskId || typeof attestParams.taskId !== 'string' || attestParams.taskId.trim() === '') {
      throw new ZkAttestationError('00005', 'Missing or invalid taskId')
    }

    // Validate taskTxHash
    if (!attestParams.taskTxHash || typeof attestParams.taskTxHash !== 'string' || attestParams.taskTxHash.trim() === '') {
      throw new ZkAttestationError('00005', 'Missing or invalid taskTxHash')
    }

    // Validate taskAttestors
    if (!attestParams.taskAttestors || !Array.isArray(attestParams.taskAttestors) || attestParams.taskAttestors.length === 0) {
      throw new ZkAttestationError('00005', 'Missing or invalid taskAttestors')
    }

    // Validate address
    if (!attestParams.address || typeof attestParams.address !== 'string' || attestParams.address.trim() === '') {
      throw new ZkAttestationError('00005', 'Missing or invalid address')
    }

    // Validate address format (Ethereum address)
    if (!ethers.utils.isAddress(attestParams.address)) {
      throw new ZkAttestationError('00005', 'Invalid address format')
    }

    // Validate timeout
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
      throw new ZkAttestationError('00005', 'Invalid timeout parameter')
    }

    // Validate requests
    if (!attestParams.requests || !Array.isArray(attestParams.requests) || attestParams.requests.length === 0) {
      throw new ZkAttestationError('00005', 'Missing or invalid requests array')
    }

    // Validate responseResolves
    if (!attestParams.responseResolves || !Array.isArray(attestParams.responseResolves) || attestParams.responseResolves.length === 0) {
      throw new ZkAttestationError('00005', 'Missing or invalid responseResolves array')
    }
  }

  async attest(
    attestParams: AttestAfterSubmitTaskParams,
    timeout: number = 2 * ONEMINUTE,
    extra?: Record<string, any>
  ): Promise<RawAttestationResultList> {
    return new Promise(async (resolve, reject) => {
      // Validate parameters
      try {
        this._validateAttestationParams(attestParams, timeout)
      } catch (error: any) {
        return reject(error)
      }
      // Check if there's already an attestation in progress
      if (this._isAttesting) {
        const errorCode = '00003';
        return reject(new ZkAttestationError(errorCode))
      }

      // Set attestation flag
      this._isAttesting = true;

      try {
        const { taskId, taskTxHash, taskAttestors: attestorIds, ...attParams } = attestParams

        // 1.get attestors info
        const attestorsInfoArr = await Promise.all(attestorIds.map((id: string) => this._nodeContract?.getNodeInfo(id)))
        const attestorsUrlsArr = attestorsInfoArr.map((info: any) => info.urls)// [['api1', 'api2'], ['api2', 'api4']]
        // console.log('getNodesInfo done', attestorsInfoArr)
        // 2.Select the fastest URL for each selected node through speed testing.
        const path = algorithmPath(attParams.attMode);
        const attestorsUrlArr = await Promise.all(
          attestorsUrlsArr.map((urls) => findFastestWs(urls, Math.min(timeout, 5000), path))
        );
        console.log('testSpeed done', attestorsUrlArr)
        // 3.Use the selected nodes to perform proofs sequentially.
        let attArr: RawAttestationResultList = []

        for (const api of attestorsUrlArr) {
          try {
            // Assemble attestation parameters for each attestor
            let extendedParamsObj = attParams.extendedParams ? JSON.parse(attParams.extendedParams) : {}
            Object.assign(extendedParamsObj, {
              taskId, taskTxHash, chainId: this.chainId,
              primusNetworkCoreSdkVersion: SDK_VERSION,
            })

            let formatAttParams = {
              ...attParams,
              algoDomain: api,
              extendedParams: JSON.stringify(extendedParamsObj)
            }
            const attestationParams = assemblyParams(formatAttParams);
            let responseIds: string[] = [];
            if (attestationParams.getAllJsonResponse === "true") {
              const { responseResolves } = attParams;
              for (const responseResolve of responseResolves) {
                responseIds.push(responseResolve[0].keyName)
              }
              // console.log('responseIds', responseIds);
              if (responseIds.length != responseResolves.length) {
                return reject(new ZkAttestationError('00015'))
              }
            }

            const result = await this._processSingleAttestation(
              api,
              attestationParams,
              responseIds,
              timeout,
              taskId,
              taskTxHash,
              attestParams.responseResolves,
              extra
            );
            attArr.push(result.encodedDataObj);
          } catch (error) {
            return reject(error);
          }
        }
        console.log('attestationList from algorithm', attArr);
        return resolve(attArr);
      } catch (error) {
        return reject(error);
      } finally {
        // Always clear the attestation flag when done
        this._isAttesting = false;
      }
    });
  }

  getExtendedData(taskId: string): any {
    return this._extendedData[taskId];
  }

  getAllJsonResponse(taskId: string): string | undefined {
    return this._allJsonResponse[taskId];
  }
  getPlainResponse(taskId: string, index: number, fieldPath: string): string | undefined {
    const jsonResponseArray = this._allJsonResponse[taskId];
    const correspondingJsonResponse = jsonResponseArray?.[index]?.content;
    if (!correspondingJsonResponse) {
      return ''
    }
    const parseType = this._allResponseResolves[taskId][index]?.[0]?.parseType  || 'html';
    if (parseType === 'html') {
      const formatFieldPath = fieldPath.endsWith('?') ? fieldPath.slice(0, -1) : fieldPath;
      const xpathValue = getRawHtmlByXPath(correspondingJsonResponse, formatFieldPath)
      return xpathValue ?? ''
    } else {
      const jsonPathValue = parseJsonByJsonPath(correspondingJsonResponse, fieldPath)
      return jsonPathValue ?? ''
    }
  }
  getPrivateData(taskId: string, keyName: string): string | undefined {
    const privateData = this._allPrivateData[taskId];
    if (!privateData || typeof privateData !== 'string') {
      return undefined;
    }
    try {
      const parsed = JSON.parse(privateData);
      return parsed[keyName];
    } catch (err) {
      console.error("Failed to parse privateData:", (err as Error).message);
      return undefined;
    }
  }

  getAesKey(taskId: string): string | undefined {
    try {
      const extendedData = this._extendedData[taskId];
      if (typeof extendedData !== 'string' || extendedData.trim() === '') {
        console.warn("No extended data provided or it's empty");
        return undefined;
      }

      const ciphertext = JSON.parse(extendedData);

      const p = ciphertext.CompleteHttpResponseCiphertext
        ?? ciphertext.PartialHttpResponseCiphertext;

      if (!p) {
        console.warn("No ciphertext found in extended data");
        return undefined;
      }

      const po = JSON.parse(p);

      return po?.packets?.[0]?.aes_key;
    } catch (err) {
      console.error("Failed to parse extended data:", (err as Error).message);
      return undefined;
    }
  }

  async getReportTxReceipt(reportTxHash: string, confirmations: number = 1, timeoutMs: number = ONEMINUTE) {
    const hasWait = (this.provider as any)?.waitForTransaction;
    const baseProvider = hasWait ? (this.provider as any) : (this.provider as any)?.provider;
    if (!baseProvider || !baseProvider.waitForTransaction) {
      throw new Error('Provider is not initialized properly');
    }
    baseProvider.pollingInterval = 1000
    return baseProvider.waitForTransaction(reportTxHash, confirmations, timeoutMs);
  }

  async withdrawBalance(tokenSymbol = TokenSymbol.ETH, limit = 100) {
    return new Promise(async (resolve, reject) => {
      try {
        const res = await this._taskContract?.withdrawBalance(tokenSymbol, limit)
        const taskTxData = TaskContract.parseTxEvent(res, 'WithdrawBalance')
        const { settledTaskIds } = taskTxData as any
        return resolve(settledTaskIds)
      } catch (error) {
        let formatErr = formatErrFn(error);
        // if (formatErr === '00016') {
        //   formatErr = new ZkAttestationError(formatErr)
        // }
        return reject(formatErr);
      }
    })
  }
  async queryRefundableTasks(address: string, tokenSymbol = TokenSymbol.ETH, offset = 0, limit = 100) {
    return new Promise(async (resolve, reject) => {
      try {
        const res = await this._taskContract?.queryUnsettledTasks(address, tokenSymbol, offset, limit)
        let obj = resultToObject(res)
        const taskInfos = obj.taskInfos
        console.log('queryUnsettledTasks', taskInfos)
        const taskTimeout = await this._taskContract?.queryTaskTimeout()
        let newArr = taskInfos.filter((i: any) => {
          // const { attestors, callback, submittedAt, submitter, taskResults, taskStatus, templateId, tokenSymbol } = i
          const taskTime = i.submittedAt.toNumber()
          console.log('taskTime', taskTime, taskTimeout)
          const refundable = Date.now() / 1000 - taskTime > (taskTimeout as number)
          return refundable
        })
        return resolve(newArr.length)
      } catch (error) {
        return reject(error)
      }
    })
  }


  // Verify & polling contract for task result by taskId
  async verifyAndPollTaskResult({ taskId, reportTxHash, intervalMs = 2000, timeoutMs = ONEMINUTE }: {
    taskId: string,
    reportTxHash?: string,
    intervalMs?: number,
    timeoutMs?: number
  }
  ): Promise<TaskResult[]> {
    const maxAttempts = timeoutMs / intervalMs;
    let attempts = 0;
    let blockNumber = 0;
    if (reportTxHash) {
      let reportTxReceipt = await this.getReportTxReceipt(reportTxHash)
      blockNumber = reportTxReceipt?.blockNumber ?? 0
    }


    return new Promise(async (resolve, reject) => {
      const formatTaskResultsFn = (taskResults: any) => {
        const fTR = taskResults.map((tr: any) => {
          const newTr = resultToObject(tr)
          newTr.attestation = resultToObject(newTr.attestation)
          newTr.attestation.request = newTr.attestation.request.map(resultToObject)
          newTr.attestation.responseResolve = newTr.attestation.responseResolve.map((i: any) => {
            const newI = resultToObject(i)
            newI.oneUrlResponseResolve = newI.oneUrlResponseResolve.map(resultToObject)
            return newI
          })
          newTr.attestation.timestamp = newTr.attestation.timestamp.toNumber()
          return newTr
        });
        return fTR
      };
      const fetchTaskDetail = async (): Promise<{
        taskStatus: TaskStatus;
        taskResults: any[];
      }> => {
        if (!this._taskContract) throw new Error('Task contract is not initialized');
        const rawDetail = await this._taskContract.queryTask(taskId, blockNumber);
        const detailObj = resultToObject(rawDetail);
        // console.log(`[verifyAndPollTaskResult] Task ${taskId} status: ${detailObj.taskStatus}`, detailObj);
        const { taskStatus = TaskStatus.INIT, taskResults = [] } = detailObj;
        return { taskStatus, taskResults };
      };
      const timerFn = () => {
        const timer = setInterval(async () => {
          attempts++;
          let taskStatus, taskResults
          try {
            const res = await fetchTaskDetail();
            taskStatus = res.taskStatus;
            taskResults = res.taskResults;

            if (taskStatus === TaskStatus.SUCCESS) {
              clearInterval(timer);
              const formatTaskResults = formatTaskResultsFn(taskResults)
              return resolve(formatTaskResults);
            }
            if (attempts >= maxAttempts) {
              if (taskStatus && [TaskStatus.PARTIAL_SUCCESS, TaskStatus.PARTIAL_SUCCESS_SETTLED].includes(taskStatus)) {
                clearInterval(timer);
                const formatTaskResults = formatTaskResultsFn(taskResults)
                return resolve(formatTaskResults);
              } else {
                clearInterval(timer);
                if (taskStatus && [TaskStatus.INIT, TaskStatus.FAILED].includes(taskStatus)) {
                  return reject(new Error("Polling fail"));
                }
                return reject(new Error("Polling timeout"));
              }
            }
          } catch (err) {
            // clearInterval(timer);
            // return reject(err);
            if (attempts >= maxAttempts) {
              if (taskStatus && [TaskStatus.PARTIAL_SUCCESS, TaskStatus.PARTIAL_SUCCESS_SETTLED].includes(taskStatus)) {
                clearInterval(timer);
                const formatTaskResults = formatTaskResultsFn(taskResults)
                return resolve(formatTaskResults);
              } else {
                clearInterval(timer);
                if (taskStatus && [TaskStatus.INIT, TaskStatus.FAILED].includes(taskStatus)) {
                  return reject(new Error("Polling fail"));
                }
                return reject(new Error("Polling timeout"));
              }
            }
          }
        }, intervalMs);
      }

      try {
        const initialDetail = await fetchTaskDetail()
        if (initialDetail?.taskStatus === TaskStatus.SUCCESS) {
          const formatTaskResults = formatTaskResultsFn(initialDetail?.taskResults)
          return resolve(formatTaskResults);
        } else {
          timerFn()
        }
      } catch {
        timerFn()
      }
    });
  }

}

export { PrimusNetwork };
export { TokenSymbol } from './types/index';
export { createBuilderDataSuffix, hasBuilderCodeSuffix, appendBuilderCodeToTxData } from './utils/builderCodeAttribution';
export { withBuilderCodeProvider } from './utils/withBuilderCodeProvider';
export { withBuilderCodeSigner } from './utils/withBuilderCodeSigner';
export {
  BASE_MAINNET_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  BASE_BUILDER_CODE_CHAIN_IDS,
  isBaseBuilderCodeChainId,
} from './config/constants';
export { BASE_BUILDER_CODE, BASE_BUILDER_CODES } from './config/builderCodes';
