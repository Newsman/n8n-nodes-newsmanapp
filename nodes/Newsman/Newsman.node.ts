import {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
  JsonObject,
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
} from 'n8n-workflow';
import { buildNewsmanProperties } from './descriptionProperties';
import {
  BRANDING_PROP_NAME,
  extractBrandingBanners,
  pickBrandingBanner,
  unwrapBrandingPayload,
} from './helpers/branding';
import { buildStandardCdnUrl, CdnResizeMode } from './helpers/cdn';
import { parseEmailList, parseJson } from './helpers/json';
import { normalizeProductGroup } from './helpers/products';

export class Newsman implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'NewsMAN',
    name: 'newsman',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description: 'Interact with NewsMAN API',
    icon: {
      light: 'file:newsman.icon.svg',
      dark: 'file:newsman.icon.dark.svg',
    },
    defaults: {
      name: 'NewsMAN',
    },
    usableAsTool: true,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [
      {
        name: 'newsmanApi',
        required: true,
      },
    ],
    properties: buildNewsmanProperties(),
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const credentials = await this.getCredentials('newsmanApi');

    const items = this.getInputData();
    const returnData: IDataObject[] = [];

    const unwrap = (axiosResponse: unknown): unknown => {
      if (
        axiosResponse &&
        typeof axiosResponse === 'object' &&
        'data' in axiosResponse
      ) {
        return (axiosResponse as { data: unknown }).data ?? axiosResponse;
      }
      return axiosResponse;
    };

    const toDataObject = (value: unknown): IDataObject => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as IDataObject;
      }
      return { data: value as IDataObject[keyof IDataObject] };
    };

    const baseUrl = 'https://api.newsman.app/v2/';
    const authToken = `${credentials.userId}-${credentials.apiKey}`;

    const newsmanRequest = async (options: {
      endpoint: string;
      method: string;
      httpMethod: 'GET' | 'POST';
      qs?: IDataObject;
      body?: IDataObject;
    }): Promise<unknown> => {
      const url = `${baseUrl}${options.endpoint}/${options.method}`;

      return await this.helpers.httpRequest({
        method: options.httpMethod,
        url,
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
        qs: options.qs,
        body: options.body,
        json: true,
      });
    };

    for (let i = 0; i < items.length; i++) {
      const operation = this.getNodeParameter('operation', i);

      let response;

      if (operation === 'getLists') {
          response = await newsmanRequest({
            endpoint: 'list',
            method: 'all',
            httpMethod: 'GET',
          });
        } else if (operation === 'getSubscriberByEmail') {
          const listId = this.getNodeParameter('listId', i) as number;
          const email = this.getNodeParameter('email', i) as string;
          response = await newsmanRequest({
            endpoint: 'subscriber',
            method: 'getByEmail',
            httpMethod: 'GET',
            qs: { list_id: listId, email },
          });
        } else if (operation === 'getSegments') {
          const listId = this.getNodeParameter('listId', i) as number;
          response = await newsmanRequest({
            endpoint: 'segment',
            method: 'all',
            httpMethod: 'GET',
            qs: { list_id: listId },
          });
        } else if (operation === 'addSegmentSubscriber') {
          const segmentId = this.getNodeParameter('segmentId', i) as number;
          const subscriberId = this.getNodeParameter(
            'subscriberId',
            i,
          ) as number;
          response = await newsmanRequest({
            endpoint: 'segment',
            method: 'addSubscriber',
            httpMethod: 'POST',
            body: { segment_id: segmentId, subscriber_id: subscriberId },
          });
        } else if (operation === 'addSegmentSubscriberByEmail') {
          const listId = this.getNodeParameter('listId', i) as number;
          const segmentId = this.getNodeParameter('segmentId', i) as number;
          const email = this.getNodeParameter('email', i) as string;

          const subscriberResponse = await newsmanRequest({
            endpoint: 'subscriber',
            method: 'getByEmail',
            httpMethod: 'GET',
            qs: { list_id: listId, email },
          });

          const subscriber = (
            Array.isArray(subscriberResponse)
              ? subscriberResponse[0]
              : subscriberResponse
          ) as IDataObject | undefined;
          const subscriberId =
            subscriber?.subscriber_id ??
            subscriber?.subscriberId ??
            subscriber?.id;

          if (!subscriberId) {
            throw new NodeOperationError(
              this.getNode(),
              `Could not resolve subscriber_id for email '${email}' in list '${listId}'`,
            );
          }

          const addResponse = await newsmanRequest({
            endpoint: 'segment',
            method: 'addSubscriber',
            httpMethod: 'POST',
            body: { segment_id: segmentId, subscriber_id: subscriberId },
          });

          response = {
            subscriber,
            addResult: addResponse,
          };
        } else if (operation === 'saveSubscribe') {
          const listId = this.getNodeParameter('listId', i) as number;
          const email = this.getNodeParameter('email', i) as string;
          const firstnameRaw = this.getNodeParameter('firstname', i) as string;
          const lastnameRaw = this.getNodeParameter('lastname', i) as string;
          const ip = this.getNodeParameter('ip', i) as string;
          const propsJson = this.getNodeParameter('propsJson', i) as string;

          const firstname = firstnameRaw?.trim() ? firstnameRaw : null;
          const lastname = lastnameRaw?.trim() ? lastnameRaw : null;
          const props = parseJson(propsJson, 'propsJson', this.getNode());

          response = await newsmanRequest({
            endpoint: 'subscriber',
            method: 'saveSubscribe',
            httpMethod: 'POST',
            body: {
              list_id: listId,
              email,
              firstname,
              lastname,
              ip,
              props: props ?? null,
            },
          });
          const saveSubscribeData = unwrap(response);
          if (
            typeof saveSubscribeData === 'number' ||
            typeof saveSubscribeData === 'string'
          ) {
            response = { subscriber_id: saveSubscribeData };
          } else {
            response = saveSubscribeData;
          }
        } else if (operation === 'messageSend') {
          const recipientsSourceRaw = this.getNodeParameter(
            'recipientsSource',
            i,
          ) as string;
          const allowedSources = [
            'fromInputItems',
            'manualJson',
            'fromExpression',
          ] as const;
          if (
            !allowedSources.includes(
              recipientsSourceRaw as (typeof allowedSources)[number],
            )
          ) {
            throw new NodeOperationError(
              this.getNode(),
              'Recipients Source was not saved as a valid mode (often caused by using an expression on the dropdown). Clear the field, pick "From Previous Items" and connect the upstream node, or pick "From Expression (JSON Array)" and set the array there.',
            );
          }
          const recipientsSource =
            recipientsSourceRaw as (typeof allowedSources)[number];

          if (
            (recipientsSource === 'fromInputItems' ||
              recipientsSource === 'fromExpression') &&
            i > 0
          ) {
            continue;
          }

          const listId = this.getNodeParameter('listId', i) as number;
          const messageFromName = this.getNodeParameter(
            'messageFromName',
            i,
          ) as string;
          const messageFromEmail = this.getNodeParameter(
            'messageFromEmail',
            i,
          ) as string;
          const messageSubject = this.getNodeParameter(
            'messageSubject',
            i,
          ) as string;
          const messageHtml = this.getNodeParameter(
            'messageHtml',
            i,
          ) as string;
          const paramsJson = this.getNodeParameter('paramsJson', i) as unknown;
          const accountId = this.getNodeParameter('accountId', i) as string;

          const message: IDataObject = {
            from_name: messageFromName,
            from_email: messageFromEmail,
            subject: messageSubject,
            html: messageHtml,
          };
          const params = parseJson(paramsJson, 'paramsJson', this.getNode());

          let recipients: unknown = null;
          if (recipientsSource === 'fromInputItems') {
            const emailField = this.getNodeParameter(
              'recipientEmailField',
              i,
            ) as string;
            const nameField = this.getNodeParameter(
              'recipientNameField',
              i,
            ) as string;
            const paramsField = this.getNodeParameter(
              'recipientParamsField',
              i,
            ) as string;

            recipients = items.map((item, itemIndex) => {
              const row = (item.json ?? {}) as IDataObject;
              const email = row[emailField];
              if (!email) {
                throw new NodeOperationError(
                  this.getNode(),
                  `Missing recipient email at input item ${itemIndex} using field '${emailField}'`,
                );
              }

              const recipient: IDataObject = { email };
              if (nameField && row[nameField] !== undefined) {
                recipient.name = row[nameField];
              }
              if (paramsField && row[paramsField] !== undefined) {
                recipient.params = row[paramsField];
              }
              return recipient;
            });
          } else if (recipientsSource === 'fromExpression') {
            const recipientsExpression = this.getNodeParameter(
              'recipientsExpression',
              i,
            ) as unknown;
            recipients = parseJson(recipientsExpression, 'recipientsExpression', this.getNode());
          } else {
            const recipientsJson = this.getNodeParameter(
              'recipientsJson',
              i,
            ) as unknown;
            recipients = parseJson(recipientsJson, 'recipientsJson', this.getNode());
          }

          if (
            !message.from_name ||
            !message.from_email ||
            !message.subject ||
            !message.html
          ) {
            throw new NodeOperationError(
              this.getNode(),
              'messageSend requires From Name, From Email, Subject, and HTML',
            );
          }
          if (recipients === null) {
            throw new NodeOperationError(
              this.getNode(),
              'Recipients must be a valid JSON array',
            );
          }
          if (!Array.isArray(recipients)) {
            throw new NodeOperationError(
              this.getNode(),
              'Recipients must be an array of objects with at least "email"',
            );
          }

          const body: IDataObject = {
            list_id: listId,
            message,
            recipients: recipients as IDataObject[],
            params: (params as IDataObject | null) ?? null,
          };
          if (accountId?.trim()) body.account_id = accountId.trim();

          response = await newsmanRequest({
            endpoint: 'transactional',
            method: 'messageSend',
            httpMethod: 'POST',
            body,
          });
        } else if (operation === 'subscriberAddTag') {
          const subscriberId = this.getNodeParameter(
            'subscriberId',
            i,
          ) as number;
          const tag = this.getNodeParameter('tag', i) as string;

          const addTagResponse = await newsmanRequest({
            endpoint: 'subscriber',
            method: 'addTag',
            httpMethod: 'POST',
            body: { subscriber_id: subscriberId, tag },
          });

          response = { success: Boolean(unwrap(addTagResponse)) };
        } else if (operation === 'smsLists') {
          response = await newsmanRequest({
            endpoint: 'sms',
            method: 'lists',
            httpMethod: 'GET',
          });
        } else if (operation === 'smsSaveSubscribe') {
          const listId = this.getNodeParameter('listId', i) as number;
          const telephone = this.getNodeParameter('telephone', i) as string;
          const firstnameRaw = this.getNodeParameter(
            'smsFirstname',
            i,
          ) as string;
          const lastnameRaw = this.getNodeParameter('smsLastname', i) as string;
          const ip = this.getNodeParameter('smsIp', i) as string;
          const propsJson = this.getNodeParameter('smsPropsJson', i) as string;

          const firstname = firstnameRaw?.trim() ? firstnameRaw : null;
          const lastname = lastnameRaw?.trim() ? lastnameRaw : null;
          const props = parseJson(propsJson, 'smsPropsJson', this.getNode());

          const smsSaveSubscribeResponse = await newsmanRequest({
            endpoint: 'sms',
            method: 'saveSubscribe',
            httpMethod: 'POST',
            body: {
              list_id: listId,
              telephone,
              firstname,
              lastname,
              ip,
              props: props ?? null,
            },
          });

          const smsSaveSubscribeData = unwrap(smsSaveSubscribeResponse);
          if (
            typeof smsSaveSubscribeData === 'number' ||
            typeof smsSaveSubscribeData === 'string'
          ) {
            response = { subscriber_id: smsSaveSubscribeData };
          } else {
            response = smsSaveSubscribeData;
          }
        } else if (operation === 'smsSendOne') {
          const listId = this.getNodeParameter('listId', i) as number;
          const text = this.getNodeParameter('smsText', i) as string;
          const to = this.getNodeParameter('smsTo', i) as string;

          response = await newsmanRequest({
            endpoint: 'sms',
            method: 'sendone',
            httpMethod: 'POST',
            body: { list_id: listId, text, to },
          });
        } else if (operation === 'getProductGroups') {
          const listId = this.getNodeParameter('listId', i) as number;
          response = await newsmanRequest({
            endpoint: 'feeds',
            method: 'getProductGroups',
            httpMethod: 'GET',
            qs: { list_id: listId },
          });
        } else if (operation === 'getProductGroup') {
          const listId = this.getNodeParameter('listId', i) as number;
          const productGroupId = this.getNodeParameter(
            'productGroupId',
            i,
          ) as string;
          response = await newsmanRequest({
            endpoint: 'feeds',
            method: 'getProductGroup',
            httpMethod: 'GET',
            qs: { list_id: listId, product_group_id: productGroupId },
          });
        } else if (operation === 'getProductGroupProducts') {
          const listId = this.getNodeParameter('listId', i) as number;
          const productGroupId = this.getNodeParameter(
            'productGroupId',
            i,
          ) as string;
          const feedOptions =
            parseJson(this.getNodeParameter('feedOptionsJson', i) as unknown,
              'feedOptionsJson', this.getNode()) ?? {};
          response = await newsmanRequest({
            endpoint: 'feeds',
            method: 'getProductGroupProducts',
            httpMethod: 'GET',
            qs: {
              list_id: listId,
              product_group_id: productGroupId,
              // v2 GET: structured values must be JSON-encoded in the query string
              options: JSON.stringify(feedOptions),
            },
          });
        } else if (operation === 'getDraftInfo') {
          const draftId = this.getNodeParameter('draftId', i) as string;
          response = await newsmanRequest({
            endpoint: 'draft',
            method: 'getDraftInfo',
            httpMethod: 'GET',
            qs: { draft_id: draftId },
          });
        } else if (operation === 'parseDraftHandlebars') {
          const listId = this.getNodeParameter('listId', i) as number;
          const draftId = this.getNodeParameter('draftId', i) as string;
          const compileParams =
            parseJson(this.getNodeParameter('compileParamsJson', i) as unknown,
              'compileParamsJson', this.getNode()) ?? {};
          response = await newsmanRequest({
            endpoint: 'draft',
            method: 'getParseDraftHTMLHandlebars',
            httpMethod: 'POST',
            body: {
              list_id: listId,
              draft_id: draftId,
              compile_params: compileParams,
            },
          });
        } else if (operation === 'createNewsletter') {
          const listId = this.getNodeParameter('listId', i) as number;
          const html = this.getNodeParameter('newsletterHtml', i) as string;
          const textRaw = this.getNodeParameter('newsletterText', i) as string;
          const newsletterProps =
            parseJson(this.getNodeParameter('newsletterPropsJson', i) as unknown,
              'newsletterPropsJson', this.getNode()) ?? {};
          const text = textRaw?.trim() ? textRaw : false;
          const created = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'create',
            httpMethod: 'POST',
            body: {
              list_id: listId,
              html: html || false,
              text,
              newsletter_props: newsletterProps,
            },
          });
          const createdData = unwrap(created);
          response =
            typeof createdData === 'number' || typeof createdData === 'string'
              ? { newsletter_id: createdData }
              : createdData;
        } else if (operation === 'scheduleNewsletter') {
          const newsletterId = this.getNodeParameter(
            'newsletterId',
            i,
          ) as string;
          const scheduleTime = this.getNodeParameter(
            'scheduleTime',
            i,
          ) as string;
          response = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'schedule',
            httpMethod: 'POST',
            body: {
              newsletter_id: newsletterId,
              schedule_time: scheduleTime,
            },
          });
        } else if (operation === 'confirmNewsletter') {
          const newsletterId = this.getNodeParameter(
            'newsletterId',
            i,
          ) as string;
          response = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'confirm',
            httpMethod: 'POST',
            body: { newsletter_id: newsletterId },
          });
        } else if (operation === 'sendNewsletterConfirm') {
          const newsletterId = this.getNodeParameter(
            'newsletterId',
            i,
          ) as string;
          response = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'sendConfirm',
            httpMethod: 'POST',
            body: { newsletter_id: newsletterId },
          });
        } else if (operation === 'setNewsletterSegments') {
          const newsletterId = this.getNodeParameter(
            'newsletterId',
            i,
          ) as string;
          const segmentIds =
            parseJson(this.getNodeParameter('segmentIdsJson', i) as unknown,
              'segmentIdsJson', this.getNode()) ?? [];
          if (!Array.isArray(segmentIds)) {
            throw new NodeOperationError(
              this.getNode(),
              'Segment IDs JSON must be an array',
            );
          }
          response = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'setSegments',
            httpMethod: 'POST',
            body: {
              newsletter_id: newsletterId,
              segment_ids: segmentIds,
            },
          });
        } else if (operation === 'sendNewsletterTest') {
          const listId = this.getNodeParameter('listId', i) as number;
          const emails = parseEmailList(this.getNodeParameter('testEmails', i) as unknown,
            'Test Emails', this.getNode());
          const subject = this.getNodeParameter('testSubject', i) as string;
          const html = this.getNodeParameter('testHtml', i) as string;
          const text = this.getNodeParameter('testText', i, '') as string;
          response = await newsmanRequest({
            endpoint: 'newsletter',
            method: 'sendTest',
            httpMethod: 'POST',
            body: {
              list_id: listId,
              html,
              text: text ?? '',
              emails,
              subject,
            },
          });
        } else if (operation === 'scheduleAutomatedNewsletter') {
          response = await runAutomatedNewsletter.call(this, {
            itemIndex: i,
            newsmanRequest,
            unwrap,
          });
      } else {
        throw new NodeOperationError(
          this.getNode(),
          `Unsupported operation: ${operation}`,
        );
      }

      returnData.push(toDataObject(unwrap(response)));
    }

    return [this.helpers.returnJsonArray(returnData)];
  }
}

async function runAutomatedNewsletter(
  this: IExecuteFunctions,
  ctx: {
    itemIndex: number;
    newsmanRequest: (options: {
      endpoint: string;
      method: string;
      httpMethod: 'GET' | 'POST';
      qs?: IDataObject;
      body?: IDataObject;
    }) => Promise<unknown>;
    unwrap: (value: unknown) => unknown;
  },
): Promise<IDataObject> {
  const i = ctx.itemIndex;
  const listId = this.getNodeParameter('listId', i) as number;
  const draftId = this.getNodeParameter('draftId', i) as string;
  const automationMode = this.getNodeParameter(
    'automationMode',
    i,
    'preview',
  ) as string;
  const isPreview = automationMode === 'preview';
  const isSendTest = automationMode === 'sendTest';
  const productGroupsMap = parseJson(this.getNodeParameter('productGroupsMapJson', i) as unknown,
    'productGroupsMapJson', this.getNode());
  const subjects = parseJson(this.getNodeParameter('subjectsJson', i) as unknown,
    'subjectsJson', this.getNode());
  const shuffleProducts = this.getNodeParameter(
    'shuffleProducts',
    i,
  ) as boolean;
  const maxProductsPerGroup = this.getNodeParameter(
    'maxProductsPerGroup',
    i,
  ) as number;
  const titleWordLimit = this.getNodeParameter('titleWordLimit', i) as number;
  const website = this.getNodeParameter('website', i) as string;
  const cdnBaseUrl = this.getNodeParameter('cdnBaseUrl', i) as string;
  const rewriteImagesViaCdn = this.getNodeParameter(
    'rewriteImagesViaCdn',
    i,
  ) as boolean;
  const productImageResizeMode = this.getNodeParameter(
    'productImageResizeMode',
    i,
    'none',
  ) as CdnResizeMode;
  const productImageWidth = this.getNodeParameter(
    'productImageWidth',
    i,
    0,
  ) as number;
  const productImageHeight = this.getNodeParameter(
    'productImageHeight',
    i,
    0,
  ) as number;
  const scheduleDelayMinutes = this.getNodeParameter(
    'scheduleDelayMinutes',
    i,
    3,
  ) as number;
  // Prefer dedicated automated-schedule fields; fall back for older saved nodes
  const scheduleTimeRaw = (
    (this.getNodeParameter('scheduleTimeAutomated', i, '') as string) ||
    (this.getNodeParameter('scheduleTime', i, '') as string) ||
    ''
  ).trim();
  const postScheduleAction = this.getNodeParameter(
    'postScheduleAction',
    i,
    'none',
  ) as string;
  const segmentIds =
    parseJson(
      this.getNodeParameter(
        'segmentIdsJsonAutomated',
        i,
        this.getNodeParameter('segmentIdsJson', i, '[]'),
      ) as unknown,
      'segmentIdsJsonAutomated',
      this.getNode(),
    ) ?? [];
  const bannerSource = this.getNodeParameter('bannerSource', i) as string;
  const includeHtml = isPreview
    ? true
    : (this.getNodeParameter('includeHtml', i, false) as boolean);
  const extraCompileParams =
    parseJson(this.getNodeParameter('extraCompileParamsJson', i, '{}') as unknown,
      'extraCompileParamsJson', this.getNode()) ?? {};

  if (!productGroupsMap || typeof productGroupsMap !== 'object' || Array.isArray(productGroupsMap)) {
    throw new NodeOperationError(
      this.getNode(),
      'Product Groups Map JSON must be an object of handlebarsKey → product_group_id',
    );
  }
  if (!Array.isArray(subjects) || subjects.length < 1) {
    throw new NodeOperationError(
      this.getNode(),
      'Subjects JSON must be a non-empty array of strings',
    );
  }

  const subject = String(subjects[Math.floor(Math.random() * subjects.length)]);
  const label = website?.trim() || `list ${listId}`;

  const compileParams: IDataObject = {
    ...(typeof extraCompileParams === 'object' &&
    extraCompileParams &&
    !Array.isArray(extraCompileParams)
      ? (extraCompileParams as IDataObject)
      : {}),
  };
  const productCounts: IDataObject = {};
  let brandingBanners: Array<{ src: string; href: string }> | undefined;

  for (const [key, groupId] of Object.entries(
    productGroupsMap as IDataObject,
  )) {
    const productsRaw = await ctx.newsmanRequest({
      endpoint: 'feeds',
      method: 'getProductGroupProducts',
      httpMethod: 'GET',
      qs: {
        list_id: listId,
        product_group_id: String(groupId),
        options: JSON.stringify({}),
      },
    });
    const unwrappedProducts = ctx.unwrap(productsRaw);
    const productsList: unknown[] = Array.isArray(productsRaw)
      ? productsRaw
      : Array.isArray(unwrappedProducts)
        ? unwrappedProducts
        : [];

    const normalized = normalizeProductGroup(productsList, {
      titleWordLimit,
      shuffle: shuffleProducts,
      maxProducts: maxProductsPerGroup,
      rewriteViaCdn: rewriteImagesViaCdn,
      website,
      cdnBaseUrl,
      resizeMode: productImageResizeMode,
      imageWidth: productImageWidth,
      imageHeight: productImageHeight,
    });

    if (normalized.length < 1) {
      throw new NodeOperationError(
        this.getNode(),
        `${label}: insufficient products for group '${key}' (id ${groupId}) for NL ${subject}`,
      );
    }

    compileParams[key] = normalized as IDataObject[];
    productCounts[key] = normalized.length;
  }

  if (bannerSource === 'manual') {
    let bannerSrc = this.getNodeParameter('bannerSrc', i) as string;
    const bannerUrl = this.getNodeParameter('bannerUrl', i) as string;
    if (!bannerSrc?.trim() || !bannerUrl?.trim()) {
      throw new NodeOperationError(
        this.getNode(),
        `${label}: banner src/url missing for NL ${subject}`,
      );
    }
    if (rewriteImagesViaCdn && website?.trim()) {
      const bannerImageResizeMode = this.getNodeParameter(
        'bannerImageResizeMode',
        i,
        'none',
      ) as CdnResizeMode;
      const bannerImageWidth = this.getNodeParameter(
        'bannerImageWidth',
        i,
        0,
      ) as number;
      const bannerImageHeight = this.getNodeParameter(
        'bannerImageHeight',
        i,
        0,
      ) as number;
      bannerSrc = buildStandardCdnUrl({
        website,
        imgSource: bannerSrc,
        cdnBaseUrl,
        resizeMode: bannerImageResizeMode,
        width: bannerImageWidth,
        height: bannerImageHeight,
      });
    }
    compileParams.banner_src = bannerSrc;
    compileParams.banner_url = bannerUrl;
  } else if (bannerSource === 'brandfetch') {
    // NewsMAN v2 list.getProp?prop_name=branding via the same Bearer credentials
    // as the rest of this node. Value "brandfetch" kept for saved-workflow compat.
    let brandResponse: unknown;
    try {
      brandResponse = await ctx.newsmanRequest({
        endpoint: 'list',
        method: 'getProp',
        httpMethod: 'GET',
        qs: {
          list_id: listId,
          prop_name: BRANDING_PROP_NAME,
        },
      });
    } catch (error) {
      throw new NodeApiError(this.getNode(), error as JsonObject, {
        message: `${label}: list.getProp(branding) failed for NL ${subject}`,
      });
    }

    const brandRaw = (ctx.unwrap(brandResponse) ?? brandResponse) as
      | IDataObject
      | null
      | undefined;
    if (brandRaw && typeof brandRaw === 'object' && brandRaw.err) {
      throw new NodeOperationError(
        this.getNode(),
        `${label}: list.getProp(branding) error for NL ${subject}: ${
          String(brandRaw.message || brandRaw.code || 'unknown error')
        }`,
      );
    }

    const brand = unwrapBrandingPayload(brandRaw);
    const banners = extractBrandingBanners(brand);
    const picked = pickBrandingBanner(banners);
    if (!picked?.src) {
      throw new NodeOperationError(
        this.getNode(),
        `${label}: list.getProp(branding) returned no banners for NL ${subject}`,
      );
    }

    let bannerSrc = picked.src;
    // extractBrandingBanners already falls back empty href → branding.website.
    const bannerUrl = picked.href || website || '';

    if (rewriteImagesViaCdn && website?.trim()) {
      const bannerImageResizeMode = this.getNodeParameter(
        'bannerImageResizeMode',
        i,
        'none',
      ) as CdnResizeMode;
      const bannerImageWidth = this.getNodeParameter(
        'bannerImageWidth',
        i,
        0,
      ) as number;
      const bannerImageHeight = this.getNodeParameter(
        'bannerImageHeight',
        i,
        0,
      ) as number;
      bannerSrc = buildStandardCdnUrl({
        website,
        imgSource: String(bannerSrc),
        cdnBaseUrl,
        resizeMode: bannerImageResizeMode,
        width: bannerImageWidth,
        height: bannerImageHeight,
      });
    }

    compileParams.banner_src = bannerSrc;
    compileParams.banner_url = bannerUrl;
    brandingBanners = banners;
  }

  const parsed = await ctx.newsmanRequest({
    endpoint: 'draft',
    method: 'getParseDraftHTMLHandlebars',
    httpMethod: 'POST',
    body: {
      list_id: listId,
      draft_id: draftId,
      compile_params: compileParams,
    },
  });
  const parsedData = (ctx.unwrap(parsed) ?? parsed) as IDataObject | undefined;
  const html = parsedData?.parsed_html ?? parsedData?.html;
  if (!html) {
    throw new NodeOperationError(
      this.getNode(),
      'Draft parse did not return parsed_html',
    );
  }

  if (isPreview || isSendTest) {
    const output: IDataObject = {
      mode: isSendTest ? 'sendTest' : 'preview',
      subject,
      html,
      product_counts: productCounts,
      draft_id: draftId,
      list_id: listId,
      parsed: parsedData,
      ...(compileParams.banner_src
        ? {
            banner_src: compileParams.banner_src,
            banner_url: compileParams.banner_url,
          }
        : {}),
      ...(brandingBanners ? { branding_banners: brandingBanners } : {}),
    };

    if (isSendTest) {
      const emails = parseEmailList(this.getNodeParameter('testEmails', i) as unknown,
        'Test Emails', this.getNode());
      const sendTestResult = await ctx.newsmanRequest({
        endpoint: 'newsletter',
        method: 'sendTest',
        httpMethod: 'POST',
        body: {
          list_id: listId,
          html,
          text: '',
          emails,
          subject,
        },
      });
      output.test_emails = emails;
      output.send_test_result = ctx.unwrap(
        sendTestResult,
      ) as IDataObject[keyof IDataObject];
    }

    return output;
  }

  const created = await ctx.newsmanRequest({
    endpoint: 'newsletter',
    method: 'create',
    httpMethod: 'POST',
    body: {
      list_id: listId,
      html,
      text: false,
      newsletter_props: {
        encoding: 'utf-8',
        subject,
      },
    },
  });
  const createdData = ctx.unwrap(created);
  const newsletterId =
    typeof createdData === 'number' || typeof createdData === 'string'
      ? createdData
      : createdData && typeof createdData === 'object'
        ? ((createdData as IDataObject).newsletter_id ??
          (createdData as IDataObject).id)
        : undefined;
  if (!newsletterId) {
    throw new NodeOperationError(
      this.getNode(),
      'newsletter.create did not return newsletter_id',
    );
  }

  if (Array.isArray(segmentIds) && segmentIds.length > 0) {
    await ctx.newsmanRequest({
      endpoint: 'newsletter',
      method: 'setSegments',
      httpMethod: 'POST',
      body: {
        newsletter_id: newsletterId,
        segment_ids: segmentIds,
      },
    });
  }

  let scheduleTime = scheduleTimeRaw;
  if (!scheduleTime) {
    const delayMs = Math.max(0, Number(scheduleDelayMinutes) || 0) * 60 * 1000;
    const when = new Date(Date.now() + delayMs);
    scheduleTime = formatUtcScheduleTime(when);
  }

  const scheduleResult = await ctx.newsmanRequest({
    endpoint: 'newsletter',
    method: 'schedule',
    httpMethod: 'POST',
    body: {
      newsletter_id: newsletterId,
      schedule_time: scheduleTime,
    },
  });

  let confirmResult: unknown = null;
  if (postScheduleAction === 'sendConfirm') {
    confirmResult = await ctx.newsmanRequest({
      endpoint: 'newsletter',
      method: 'sendConfirm',
      httpMethod: 'POST',
      body: { newsletter_id: newsletterId },
    });
  } else if (postScheduleAction === 'confirm') {
    confirmResult = await ctx.newsmanRequest({
      endpoint: 'newsletter',
      method: 'confirm',
      httpMethod: 'POST',
      body: { newsletter_id: newsletterId },
    });
  }

  const output: IDataObject = {
    mode: 'schedule',
    subject,
    newsletter_id: newsletterId,
    schedule_time: scheduleTime,
    schedule_result: ctx.unwrap(scheduleResult) as IDataObject[keyof IDataObject],
    post_schedule_action: postScheduleAction,
    confirm_result:
      confirmResult === null
        ? null
        : (ctx.unwrap(confirmResult) as IDataObject[keyof IDataObject]),
    product_counts: productCounts,
    draft_id: draftId,
    list_id: listId,
    ...(compileParams.banner_src
      ? {
          banner_src: compileParams.banner_src,
          banner_url: compileParams.banner_url,
        }
      : {}),
    ...(brandingBanners ? { branding_banners: brandingBanners } : {}),
  };
  if (includeHtml) {
    output.html = html;
    output.parsed = parsedData;
  }
  return output;
}

function formatUtcScheduleTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    ` ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}
