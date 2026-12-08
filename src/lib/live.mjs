// AWS-backed live-update plumbing: WebSocket connection registry + push. Lambda entry points only.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const table = () => process.env.CONNECTIONS_TABLE;
let mgmt = null;

export const connectionStore = {
  async put(item) {
    await ddb.send(new PutCommand({ TableName: table(), Item: item }));
  },
  async remove(connectionId) {
    await ddb.send(new DeleteCommand({ TableName: table(), Key: { connectionId } }));
  },
  async listByOwner(owner) {
    const r = await ddb.send(new QueryCommand({
      TableName: table(),
      IndexName: 'owner-index',
      KeyConditionExpression: '#o = :o',
      ExpressionAttributeNames: { '#o': 'owner' },
      ExpressionAttributeValues: { ':o': owner },
    }));
    return (r.Items || []).map((i) => i.connectionId);
  },
};

/** Sends a JSON message to one connection. Returns false if the connection is gone. */
export async function postToConnection(connectionId, message) {
  mgmt ||= new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
  try {
    await mgmt.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: JSON.stringify(message) }));
    return true;
  } catch (e) {
    if (e.name === 'GoneException' || e.$metadata?.httpStatusCode === 410) return false;
    throw e;
  }
}

export const liveNotifier = { connections: connectionStore, post: postToConnection };
