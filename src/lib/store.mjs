// AWS-backed implementations. Only imported by Lambda entry points, never by unit tests.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, DeleteCommand,
  UpdateCommand, BatchWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const sqs = new SQSClient({});

const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};

export const linkStore = {
  async get(code) {
    const r = await ddb.send(new GetCommand({ TableName: env('LINKS_TABLE'), Key: { code } }));
    return r.Item;
  },
  /** Returns false if the code is already taken. */
  async putNew(item) {
    try {
      await ddb.send(new PutCommand({
        TableName: env('LINKS_TABLE'), Item: item, ConditionExpression: 'attribute_not_exists(code)',
      }));
      return true;
    } catch (e) {
      if (e.name === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  },
  async listByOwner(owner, { limit = 50, cursor } = {}) {
    const r = await ddb.send(new QueryCommand({
      TableName: env('LINKS_TABLE'),
      IndexName: 'owner-index',
      KeyConditionExpression: '#o = :o',
      ExpressionAttributeNames: { '#o': 'owner' },
      ExpressionAttributeValues: { ':o': owner },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: cursor,
    }));
    return { items: r.Items || [], cursor: r.LastEvaluatedKey };
  },
  /** Deletes only if the caller owns the link. Returns false otherwise. */
  async deleteOwned(code, owner) {
    try {
      await ddb.send(new DeleteCommand({
        TableName: env('LINKS_TABLE'), Key: { code },
        ConditionExpression: '#o = :o',
        ExpressionAttributeNames: { '#o': 'owner' },
        ExpressionAttributeValues: { ':o': owner },
      }));
      return true;
    } catch (e) {
      if (e.name === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  },
  /** Returns { owner, clicks } after the update, or null if the link no longer exists. */
  async addClicks(code, n, lastClickAt) {
    try {
      const r = await ddb.send(new UpdateCommand({
        TableName: env('LINKS_TABLE'), Key: { code },
        UpdateExpression: 'ADD clicks :n SET lastClickAt = :t',
        ConditionExpression: 'attribute_exists(code)', // don't resurrect deleted links
        ExpressionAttributeValues: { ':n': n, ':t': lastClickAt },
        ReturnValues: 'ALL_NEW',
      }));
      return { owner: r.Attributes.owner, clicks: r.Attributes.clicks };
    } catch (e) {
      if (e.name !== 'ConditionalCheckFailedException') throw e;
      return null;
    }
  },
};

export const clickStore = {
  async putMany(items) {
    for (let i = 0; i < items.length; i += 25) {
      let req = { [env('CLICKS_TABLE')]: items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } })) };
      for (let attempt = 0; attempt < 5 && Object.keys(req).length; attempt++) {
        const r = await ddb.send(new BatchWriteCommand({ RequestItems: req }));
        req = r.UnprocessedItems || {};
        if (Object.keys(req).length) await new Promise((res) => setTimeout(res, 50 * 2 ** attempt));
      }
      if (Object.keys(req).length) throw new Error('unprocessed click writes after retries');
    }
  },
  async queryRecent(code, sinceMs, cap = 10000) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const r = await ddb.send(new QueryCommand({
        TableName: env('CLICKS_TABLE'),
        KeyConditionExpression: 'code = :c AND sk >= :s',
        ExpressionAttributeValues: { ':c': code, ':s': String(sinceMs) },
        ScanIndexForward: false,
        ExclusiveStartKey,
      }));
      items.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey && items.length < cap);
    return { items: items.slice(0, cap), truncated: Boolean(ExclusiveStartKey) };
  },
};

export const rateLimitStore = {
  async increment(key, ttl) {
    const r = await ddb.send(new UpdateCommand({
      TableName: env('RATELIMIT_TABLE'), Key: { pk: key },
      UpdateExpression: 'ADD hits :one SET #ttl = if_not_exists(#ttl, :ttl)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':one': 1, ':ttl': ttl },
      ReturnValues: 'UPDATED_NEW',
    }));
    return r.Attributes.hits;
  },
};

export const clickQueue = {
  async send(click) {
    await sqs.send(new SendMessageCommand({ QueueUrl: env('CLICK_QUEUE_URL'), MessageBody: JSON.stringify(click) }));
  },
};
