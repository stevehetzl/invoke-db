// The home page's "An API in a few lines": plain fetch against the public API, narrow enough for
// a phone (code-samples.test.mjs). scripts/api-smoke.mjs runs each one against a backend, with
// only the address, the key and the row's _id swapped.

export const search = `
const url =
  'https://api.invokedb.com/api/v1' +
  '/query?table=contacts';
const headers = {
  Authorization: 'Bearer your_api_key',
  'Content-Type': 'application/json'
};

const res = await fetch(url, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    filters: [
      {
        column: 'first_name',
        op: 'eq',
        value: 'River'
      }
    ],
    limit: 10
  })
});
const { data } = await res.json();
`;

export const create = `
const url =
  'https://api.invokedb.com/api/v1' +
  '/create?table=contacts';
const headers = {
  Authorization: 'Bearer your_api_key',
  'Content-Type': 'application/json'
};

await fetch(url, {
  method: 'POST',
  headers,
  body: JSON.stringify([
    {
      first_name: 'Malcolm',
      last_name: 'Reynolds'
    }
  ])
});
`;

export const update = `
const url =
  'https://api.invokedb.com/api/v1' +
  '/update?table=contacts';
const headers = {
  Authorization: 'Bearer your_api_key',
  'Content-Type': 'application/json'
};

await fetch(url, {
  method: 'PUT',
  headers,
  body: JSON.stringify([
    {
      _id: '5eb95a3ec49a22205bc36273',
      first_name: 'River',
      last_name: 'Tam'
    }
  ])
});
`;

export const remove = `
const url =
  'https://api.invokedb.com/api/v1' +
  '/delete?table=contacts';
const headers = {
  Authorization: 'Bearer your_api_key',
  'Content-Type': 'application/json'
};

const _id = '5eb95a3ec49a22205bc36273';

await fetch(url, {
  method: 'POST',
  headers,
  body: JSON.stringify([_id])
});
`;
