import { Nodes } from './WorkDetailHead';

export function WorkCommandDetail({ status, location, terminal }: {
  status: string; location: string; terminal: HTMLElement;
}) {
  return <>
    <div className="work-head" role="status">{status}</div>
    <div className="work-location">{location}</div>
    <Nodes nodes={[terminal]} />
  </>;
}
