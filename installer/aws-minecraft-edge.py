#!/usr/bin/env python3
"""Generate an opt-in AWS CloudFormation template. No AWS API calls or changes."""
import argparse
import json

def template(start, end):
    if not 1024 <= start <= end <= 65535 or end-start >= 50 or start <= 7443 <= end:
        raise ValueError("Select up to 50 game-only TCP ports (not agent port 7443).")
    ref = lambda name: {"Ref": name}
    get = lambda name, attr: {"Fn::GetAtt": [name, attr]}
    resources = {
        "EdgeSecurityGroup": {"Type": "AWS::EC2::SecurityGroup", "Properties": {
            "GroupDescription": "Nimbus public Minecraft TCP edge", "VpcId": ref("VpcId"),
            "SecurityGroupIngress": [{"IpProtocol":"tcp","FromPort":start,"ToPort":end,"CidrIp":"0.0.0.0/0"}],
            "SecurityGroupEgress": [{"IpProtocol":"tcp","FromPort":start,"ToPort":end,"DestinationSecurityGroupId":ref("OriginSecurityGroupId")}]
        }},
        "OriginIngress": {"Type":"AWS::EC2::SecurityGroupIngress","Properties":{
            "GroupId":ref("OriginSecurityGroupId"),"IpProtocol":"tcp","FromPort":start,"ToPort":end,
            "SourceSecurityGroupId":get("EdgeSecurityGroup","GroupId")
        }},
        "Edge": {"Type":"AWS::ElasticLoadBalancingV2::LoadBalancer","Properties":{
            "Type":"network","Scheme":"internet-facing","IpAddressType":"ipv4",
            "Subnets":ref("PublicSubnets"),"SecurityGroups":[get("EdgeSecurityGroup","GroupId")],
            "LoadBalancerAttributes":[{"Key":"load_balancing.cross_zone.enabled","Value":"true"}]
        }}
    }
    for port in range(start,end+1):
        target, listener = f"Target{port}", f"Listener{port}"
        resources[target]={"Type":"AWS::ElasticLoadBalancingV2::TargetGroup","Properties":{
            "VpcId":ref("VpcId"),"Protocol":"TCP","Port":port,"TargetType":"instance",
            "Targets":[{"Id":ref("NodeInstanceId"),"Port":port}],
            "HealthCheckProtocol":"TCP","HealthCheckPort":"traffic-port"
        }}
        resources[listener]={"Type":"AWS::ElasticLoadBalancingV2::Listener","Properties":{
            "LoadBalancerArn":ref("Edge"),"Port":port,"Protocol":"TCP",
            "DefaultActions":[{"Type":"forward","TargetGroupArn":ref(target)}]
        }}
    return {"AWSTemplateFormatVersion":"2010-09-09","Description":"Nimbus TCP game ingress (AWS Shield Standard infrastructure; origin isolation required)",
      "Parameters":{"VpcId":{"Type":"AWS::EC2::VPC::Id"},"PublicSubnets":{"Type":"List<AWS::EC2::Subnet::Id>"},
        "NodeInstanceId":{"Type":"AWS::EC2::Instance::Id"},"OriginSecurityGroupId":{"Type":"AWS::EC2::SecurityGroup::Id"}},
      "Resources":resources,"Outputs":{"GameIngressHostname":{"Value":get("Edge","DNSName")},"EdgeSecurityGroupId":{"Value":get("EdgeSecurityGroup","GroupId")}}}

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start",type=int,default=4001)
    parser.add_argument("--end",type=int,default=4050)
    args=parser.parse_args()
    try:
        print(json.dumps(template(args.start,args.end),indent=2))
    except ValueError as error:
        parser.error(str(error))
