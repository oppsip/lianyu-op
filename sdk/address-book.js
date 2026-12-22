import { createHash, createPublicKey, verify } from 'node:crypto'

// Compare the pinned address from a separate channel, not a value in the file.
export function verifyAddressBook(packet, expectedAddress) {
  const data = JSON.parse(packet.body)
  function identity(person) {
    const pub = createPublicKey(person.signingKey)
    const address = 'lian:' + createHash('sha256').update(person.signingKey).digest('hex')
    if (
      pub.asymmetricKeyType !== 'ed25519' ||
      address !== person.address ||
      pub.export({ type: 'spki', format: 'pem' }) !== person.signingKey
    )
      throw Error('地址校验失败')
    return pub
  }
  if (
    data.v !== 1 ||
    data.type !== 'address-book' ||
    data.owner.address !== expectedAddress ||
    !verify(null, Buffer.from(packet.body), identity(data.owner), Buffer.from(packet.sig, 'base64url'))
  ) {
    throw Error('通讯录签名或所属身份不符')
  }
  for (const contact of data.contacts) identity(contact)
  return data
}
